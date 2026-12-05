"""Log a Discord channel from the Windows notifications the Discord desktop app raises.

Nothing here touches Discord: no token, no API, no browser. Windows keeps every
toast in its notification database (wpndatabase.db, SQLite in WAL mode, held
open by Windows). Each run copies the database and its -wal into a temp dir,
opens the copy read-only, takes the Discord toasts that arrived since the last
run, keeps those of the target channel and appends them to
season12/discord/<channel>.md. The plan and its limits: season12/discord-plan.md.

    python tools/discord_watch.py                       # one poll
    python tools/discord_watch.py --channel season      # filter by the channel name the toast shows
    python tools/discord_watch.py --list                # the Discord toasts Windows holds now, nothing written
    python tools/discord_watch.py --selftest            # parse a sample payload

Discord toasts are short-lived as text: once Discord clears a toast (the
message was read in the app, or the toast was dismissed) Windows keeps only a
`toastCondensed` stub with no payload. Poll every 2-5 minutes; a stub that
arrived after the last poll and was never read with its text is counted as
missed and reported.
"""

import argparse
import datetime as dt
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'season12', 'discord')
STATE = os.path.join(OUT_DIR, '.watch-state.json')
RUNLOG = os.path.join(OUT_DIR, 'watch.log')
WPN = os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db')
DISCORD_APPS = ('com.squirrel.Discord.Discord', 'com.squirrel.DiscordPTB.DiscordPTB',
                'com.squirrel.DiscordCanary.DiscordCanary')

DEFAULT_SERVER_ID = '860665589738635336'
DEFAULT_CHANNEL_ID = '865977330593693716'
KEEP_SEEN_DAYS = 7

BIDI_RE = re.compile('[‎‏‪-‮⁦-⁩]')
URL_RE = re.compile(r'channels/(\d+|@me)/(\d+)')
# Discord's title for a server message: "Author (#channel, Server)"; a thread or
# a newer client may order it differently, so the channel is any "#name" inside
# the last pair of parentheses.
TITLE_RE = re.compile(r'^(?P<author>.*?)\s*\((?P<where>[^()]*)\)\s*$')


def filetime(t):
    """FILETIME (100 ns since 1601, UTC) to an aware local datetime."""
    utc = dt.datetime(1601, 1, 1, tzinfo=dt.timezone.utc) + dt.timedelta(microseconds=t // 10)
    return utc.astimezone()


def snapshot(tmp):
    """Copy the live database into tmp and open the copy read-only.

    The -wal is copied first: if Windows checkpoints between the two copies the
    database file then already holds those pages, and replaying the older WAL
    over it changes nothing. The -shm is left behind; SQLite rebuilds the index
    from the WAL.
    """
    db = os.path.join(tmp, 'wpndatabase.db')
    for stale in (db + '-wal', db + '-shm'):  # a retry reuses tmp
        if os.path.exists(stale):
            os.remove(stale)
    if os.path.exists(WPN + '-wal'):
        shutil.copyfile(WPN + '-wal', db + '-wal')
    shutil.copyfile(WPN, db)
    uri = 'file:' + db.replace('\\', '/') + '?mode=ro'
    con = sqlite3.connect(uri, uri=True)
    con.execute('select count(*) from Notification').fetchone()
    return con


def parse_payload(xml):
    """Toast XML -> dict(texts, launch, channel_url ids, author, channel, server)."""
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return None
    # Discord wraps names in Unicode isolates (U+2068 ... U+2069).
    texts = [BIDI_RE.sub('', t.text or '').strip() for t in root.iter('text')]
    launch = root.get('launch') or ''
    blob = launch + ' ' + ' '.join(a.get('arguments') or '' for a in root.iter('action'))
    m = URL_RE.search(blob)
    out = {'texts': texts, 'launch': launch,
           'server_id': m.group(1) if m else None, 'channel_id': m.group(2) if m else None,
           'author': None, 'channel': None, 'server': None}
    title = texts[0] if texts else ''
    tm = TITLE_RE.match(title)
    if tm:
        where = tm.group('where')
        parts = [p.strip() for p in where.split(',')]
        chans = [p[1:].strip() for p in parts if p.startswith('#')]
        if chans:
            out['author'] = tm.group('author')
            out['channel'] = chans[0]
            rest = [p for p in parts if not p.startswith('#')]
            out['server'] = ', '.join(rest) or None
    if out['author'] is None:
        out['author'] = title
    out['body'] = '\n'.join(t for t in texts[1:] if t)
    return out


def discord_rows(con):
    q = ('select n.Id, n.ArrivalTime, n.Type, n.Payload, h.PrimaryId from Notification n '
         'join NotificationHandler h on h.RecordId = n.HandlerId where h.PrimaryId in (%s) '
         'order by n.ArrivalTime' % ','.join('?' * len(DISCORD_APPS)))
    for nid, arrival, typ, payload, app in con.execute(q, DISCORD_APPS):
        if isinstance(payload, bytes):
            payload = payload.decode('utf-8', 'replace')
        yield {'id': nid, 'arrival': arrival, 'type': typ, 'payload': payload, 'app': app}


def toast_enabled(con):
    """Windows' own per-app toast switch for Discord (HandlerSettings s:toast); None if unknown."""
    q = ('select s.Value from HandlerSettings s join NotificationHandler h on h.RecordId = s.HandlerId '
         "where h.PrimaryId in (%s) and s.SettingKey = 's:toast'" % ','.join('?' * len(DISCORD_APPS)))
    vals = [v for (v,) in con.execute(q, DISCORD_APPS)]
    return None if not vals else any(vals)


def discord_running():
    try:
        out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq Discord.exe', '/NH'],
                             capture_output=True, text=True, timeout=20,
                             creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)).stdout
    except Exception:
        return None
    return 'Discord.exe' in out


def load_state():
    try:
        with open(STATE, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_state(st):
    tmp = STATE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(st, f, indent=1)
    os.replace(tmp, STATE)


def matches(msg, args):
    if msg['channel_id']:
        return msg['channel_id'] == args.channel_id
    if not args.channel:
        return False
    if (msg['channel'] or '').lower() != args.channel.lower():
        return False
    return not args.server or (msg['server'] or '').lower() == args.server.lower()


def log_name(args):
    # The id, not the name: the file stays the same when --channel is added later.
    return args.channel_id


def format_entry(msg, when):
    body = msg['body'] or '(no text: an attachment, embed or sticker)'
    body = '\n'.join('> ' + line if line else '>' for line in body.splitlines())
    author = re.sub(r'([\\`*_\[\]<>#|~])', r'\\\1', msg['author'] or '?')
    return '**%s** %s\n%s\n\n' % (author, when.strftime('%Y-%m-%d %H:%M:%S %z'), body)


def ensure_log(path, args):
    if not os.path.exists(path):
        with open(path, 'w', encoding='utf-8') as f:
            f.write('# Discord %s\n\nServer %s, channel %s, read from Windows notifications by '
                    'tools/discord_watch.py (season12/discord-plan.md). Times are local. Text can be '
                    'cut short; attachments and embeds are missing.\n\n'
                    % (('#' + args.channel) if args.channel else 'channel ' + args.channel_id, args.server_id, args.channel_id))


def runlog(line):
    stamp = dt.datetime.now().astimezone().strftime('%Y-%m-%d %H:%M:%S')
    with open(RUNLOG, 'a', encoding='utf-8') as f:
        f.write('%s %s\n' % (stamp, line))


def poll(args):
    os.makedirs(OUT_DIR, exist_ok=True)
    st = load_state()
    marker = st.get('marker', 0)
    seen = st.get('seen', {})
    warnings = []
    with tempfile.TemporaryDirectory(prefix='wpn-') as tmp:
        con = None
        for attempt in range(2):
            try:
                con = snapshot(tmp)
                rows = list(discord_rows(con))
                enabled = toast_enabled(con)
                break
            except (sqlite3.Error, OSError) as e:
                if con:
                    con.close()
                con = None
                if attempt:
                    warnings.append('could not read the notification database: %s' % e)
                    rows, enabled = [], None
        if con:
            con.close()

    log_path = os.path.join(OUT_DIR, log_name(args) + '.md')
    ensure_log(log_path, args)
    written = missed = other = bad = 0
    others = {}
    entries = []
    newest = max((r['arrival'] for r in rows), default=0)
    for r in rows:
        key = '%d:%d' % (r['id'], r['arrival'])
        if key in seen:
            continue
        if r['payload'] is None:
            # Cleared before we read it. Only stubs newer than the last poll
            # count as missed; older ones predate the watcher.
            if r['arrival'] > marker and marker:
                missed += 1
            seen[key] = r['arrival']
            continue
        msg = parse_payload(r['payload'])
        seen[key] = r['arrival']
        if not msg:
            bad += 1
            continue
        if matches(msg, args):
            entries.append(format_entry(msg, filetime(r['arrival'])))
            written += 1
            st['last_written'] = max(st.get('last_written', 0), r['arrival'])
        else:
            other += 1
            label = '#%s (%s)' % (msg['channel'], msg['server']) if msg['channel'] else 'DM or other'
            others[label] = others.get(label, 0) + 1
    if entries:
        with open(log_path, 'a', encoding='utf-8') as f:
            f.writelines(entries)

    # Health.
    running = discord_running()
    if running is False:
        warnings.append('Discord is not running: no toasts can arrive')
    if enabled is False:
        warnings.append('Windows has toasts turned off for Discord (Settings > System > Notifications)')
    last = max(newest, st.get('last_toast', 0))
    if last:
        age_h = (dt.datetime.now(dt.timezone.utc) - filetime(last)).total_seconds() / 3600
        if age_h > args.stale_hours:
            warnings.append('no Discord toast for %.1f h (channel notifications set to All Messages?)' % age_h)
        else:
            # Toasts arrive, but none of the channel (since the watcher's
            # first run when it has logged none yet).
            since = st.setdefault('last_written', st.setdefault('started', last))
            ch_h = (dt.datetime.now(dt.timezone.utc) - filetime(since)).total_seconds() / 3600
            if ch_h > args.stale_hours:
                warnings.append('no toast of the channel for %.1f h while other Discord toasts arrive '
                                '(channel set to All Messages? --channel right?)' % ch_h)
    if bad:
        warnings.append('%d Discord toast(s) had XML this script cannot parse (format changed?)' % bad)
    if missed:
        warnings.append('%d Discord toast(s) were cleared before this poll could read them' % missed)

    cutoff = newest - KEEP_SEEN_DAYS * 86400 * 10**7
    st['seen'] = {k: v for k, v in seen.items() if v >= cutoff}
    st['marker'] = max(marker, newest)
    st['last_toast'] = last
    st['written'] = st.get('written', 0) + written
    st['missed'] = st.get('missed', 0) + missed

    summary = 'discord toasts held:%d new for #%s:%d other:%d missed:%d running:%s' % (
        len(rows), log_name(args), written, other, missed, running)
    if others:
        summary += ' others:' + json.dumps(others, ensure_ascii=False)
    print(summary)
    for w in warnings:
        print('WARN ' + w)
    # watch.log gets a line when something was written or missed, and a
    # warning when the set of warnings changes (a quiet channel would
    # otherwise add one every poll); the stale-age number is left out of the
    # comparison.
    sig = sorted(re.sub(r'[\d.]+ h', 'N h', w) for w in warnings)
    changed = sig != st.get('warned', [])
    if written or missed or changed or args.verbose_log:
        runlog(summary)
    if changed:
        for w in warnings:
            runlog('WARN ' + w)
        if not warnings:
            runlog('OK warnings cleared')
    st['warned'] = sig
    save_state(st)
    return 1 if warnings else 0


def list_held():
    with tempfile.TemporaryDirectory(prefix='wpn-') as tmp:
        con = snapshot(tmp)
        rows = list(discord_rows(con))
        print('toast switch for Discord:', toast_enabled(con))
        con.close()
    print('Discord running:', discord_running())
    print('%d Discord notification(s) held' % len(rows))
    for r in rows:
        when = filetime(r['arrival']).strftime('%Y-%m-%d %H:%M:%S')
        if r['payload'] is None:
            print('  %s id %d %s: no payload (cleared)' % (when, r['id'], r['type']))
            continue
        msg = parse_payload(r['payload']) or {}
        print('  %s id %d %s: author=%r channel=%r server=%r ids=%s/%s' % (
            when, r['id'], r['type'], msg.get('author'), msg.get('channel'), msg.get('server'),
            msg.get('server_id'), msg.get('channel_id')))
        print('    ' + (msg.get('body') or '').replace('\n', '\n    ')[:500])
        if not msg.get('channel'):
            print('    raw: ' + r['payload'][:800])


SAMPLE = ('<toast launch="discord://-/channels/860665589738635336/865977330593693716">'
          '<visual><binding template="ToastGeneric"><text>somebody (#season, Screeps)</text>'
          '<text>nodes in E5 are down again\nraiders came at tick 120k</text>'
          '<image placement="appLogoOverride" src="C:\\x.png"/></binding></visual></toast>')


def selftest():
    m = parse_payload(SAMPLE)
    assert m['author'] == 'somebody' and m['channel'] == 'season' and m['server'] == 'Screeps', m
    assert m['channel_id'] == DEFAULT_CHANNEL_ID and m['server_id'] == DEFAULT_SERVER_ID, m
    m2 = parse_payload(SAMPLE.replace('discord://-/channels/860665589738635336/865977330593693716', 'x'))
    assert m2['channel_id'] is None and m2['channel'] == 'season'
    print(format_entry(m, dt.datetime.now().astimezone()), end='')
    print('selftest ok')


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--channel', help="channel name as the toast shows it, without '#', "
                    'used when the toast carries no channel link')
    ap.add_argument('--server', help='server name as the toast shows it (optional extra filter)')
    ap.add_argument('--channel-id', default=DEFAULT_CHANNEL_ID)
    ap.add_argument('--server-id', default=DEFAULT_SERVER_ID)
    ap.add_argument('--stale-hours', type=float, default=12,
                    help='warn when no Discord toast arrived for this long (default 12)')
    ap.add_argument('--verbose-log', action='store_true', help='write a watch.log line on every run')
    ap.add_argument('--list', action='store_true', help='print the Discord toasts Windows holds; write nothing')
    ap.add_argument('--selftest', action='store_true')
    args = ap.parse_args()
    if sys.stdout is not None and hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(errors='replace')  # emoji on a cp1252 console
    if args.selftest:
        return selftest()
    if args.list:
        return list_held()
    sys.exit(poll(args))


if __name__ == '__main__':
    main()
