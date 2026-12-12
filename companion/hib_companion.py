#!/usr/bin/env python3
"""HIB FFmpeg Companion  -  OPTIONAL helper for the Host Imagus Bridge (HIB) Firefox / Floorp add-on.

What it does
    Some videos cannot be played by the browser or by HIB itself (for example 4:2:2 / 4:4:4 / 12-bit HEVC, or sound such as DTS and TrueHD).
    When you switch this companion on in HIB, HIB asks it to stream such a video. The companion runs YOUR copy of FFmpeg, which converts the video
    on the fly to ordinary H.264 + AAC, and serves the result to HIB as a normal seekable HLS stream on 127.0.0.1 (your own computer only).

What it does NOT do
    * It is off unless you turn it on in HIB, and HIB works exactly as before without it.
    * It does not contain or download FFmpeg: you point it at your own FFmpeg folder.
    * It listens on 127.0.0.1 only, on a random port, behind a random secret that only HIB receives (through the browser's native messaging).
    * It only accepts http / https addresses, and nothing else is ever read from your disk.
    * It writes only temporary segment files (deleted when you stop watching) and a small log file next to this script.

Pure Python 3 (standard library only). No installation of packages.

Modes
    --install             one-time setup for the current Windows user (registers this program with Firefox / Floorp); --uninstall removes it
    --status              show what was found (FFmpeg, registration)
    (no arguments)        native messaging host, started by the browser                (used by HIB)
    --serve               run the HTTP server only and print its address               (for testing)
    --open URL            with --serve: also create a stream for URL and print the playlist address
"""
import os, sys, json, struct, threading, subprocess, time, shutil, secrets, tempfile, re, atexit, math, glob
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

VERSION = '1.2.2'
SEG = 6                 # seconds per HLS segment
LOOKAHEAD = 8           # a running conversion is stopped when it is this many segments ahead of the player (saves the CPU)
RESTART_GAP = 3         # a request this many segments beyond the running conversion starts a new one at the requested segment
KEEP_BEHIND = 14        # finished segments further than this behind the player are deleted (saves the disk)
HERE = os.path.dirname(os.path.abspath(__file__))
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:160.0) Gecko/20100101 Firefox/160.0'
LOG = os.path.join(HERE, 'hib_companion.log')
NOWIN = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
LOWPRIO = getattr(subprocess, 'BELOW_NORMAL_PRIORITY_CLASS', 0)   # the conversion must never starve the browser or the rest of the PC


def log(*a):
    try:
        with open(LOG, 'a', encoding='utf-8') as f:
            f.write(time.strftime('%H:%M:%S ') + ' '.join(str(x) for x in a) + '\n')
    except Exception:
        pass


try:
    if os.path.exists(LOG) and os.path.getsize(LOG) > 1000000:
        os.remove(LOG)
except Exception:
    pass


class Config:
    ffmpeg_dir = ''
    max_height = 1080       # 0 = keep the size of the video
    encoder = 'auto'        # auto | libx264 | h264_amf | h264_nvenc | h264_qsv   (auto = libx264: predictable on every computer)
    crf = 21
    preset = 'veryfast'


CFG = Config()


def find_exe(name):
    dirs = []
    if CFG.ffmpeg_dir:
        d = CFG.ffmpeg_dir
        dirs += [d, os.path.join(d, 'bin')] + glob.glob(os.path.join(d, '*', 'bin'))
    dirs += [HERE, os.path.join(HERE, 'bin')]
    for d in dirs:
        for ext in ('.exe', ''):
            p = os.path.join(d, name + ext)
            if os.path.isfile(p):
                return p
    return shutil.which(name)


def run(cmd, timeout=40):
    return subprocess.run(cmd, capture_output=True, timeout=timeout, creationflags=NOWIN)


def ffmpeg_info():
    ff, fp = find_exe('ffmpeg'), find_exe('ffprobe')
    info = {'found': bool(ff and fp), 'ffmpeg': ff, 'ffprobe': fp, 'version': None, 'encoders': []}
    if not info['found']:
        return info
    try:
        v = run([ff, '-hide_banner', '-version'], 15).stdout.decode('utf-8', 'replace').splitlines()
        info['version'] = v[0][:120] if v else None
        enc = run([ff, '-hide_banner', '-encoders'], 20).stdout.decode('utf-8', 'replace')
        info['encoders'] = [e for e in ('libx264', 'h264_amf', 'h264_nvenc', 'h264_qsv') if re.search(r'\s' + e + r'\s', enc)]
        info['aac'] = bool(re.search(r'\saac\s', enc))
    except Exception as e:
        info['error'] = str(e)[:120]
    return info


def clean_url(url):
    u = str(url or '').strip()
    if not re.match(r'^https?://[^\s\x00-\x1f]+$', u, re.I) or len(u) > 4000:
        raise ValueError('only an http / https address is accepted')
    return u


def in_args(url, referer):
    """input options for FFmpeg / FFprobe: only the network protocols are allowed (no file:, concat:, ...)"""
    hdr = 'User-Agent: ' + UA + '\r\n'
    if referer and re.match(r'^https?://[^\s\x00-\x1f]+$', referer):
        hdr += 'Referer: ' + referer + '\r\n'
    return ['-protocol_whitelist', 'http,https,tcp,tls,crypto', '-headers', hdr, '-i', url]


def probe(url, referer):
    fp = find_exe('ffprobe')
    if not fp:
        raise RuntimeError('ffprobe was not found in the FFmpeg folder')
    cmd = [fp, '-v', 'error', '-print_format', 'json', '-show_entries',
           'format=duration:stream=index,codec_type,codec_name,profile,width,height,r_frame_rate,pix_fmt,color_transfer,color_primaries,color_space,channels,channel_layout:stream_tags=language']
    cmd += in_args(url, referer)
    r = run(cmd, 60)
    if r.returncode != 0:
        raise RuntimeError('could not read the video: ' + r.stderr.decode('utf-8', 'replace').strip()[-160:])
    j = json.loads(r.stdout.decode('utf-8', 'replace') or '{}')
    streams = j.get('streams', [])
    v = next((s for s in streams if s.get('codec_type') == 'video'), None)
    a = [s for s in streams if s.get('codec_type') == 'audio']
    dur = float((j.get('format') or {}).get('duration') or 0)
    if not v:
        raise RuntimeError('no video stream found')
    if not (dur > 0):
        raise RuntimeError('the video has no known length (a live stream cannot be converted)')
    num, _, den = (v.get('r_frame_rate') or '24/1').partition('/')
    try:
        fps = float(num) / float(den or 1)
    except Exception:
        fps = 24.0
    return {'duration': dur, 'width': int(v.get('width') or 0), 'height': int(v.get('height') or 0), 'fps': fps if 1 < fps < 241 else 24.0,
            'codec': v.get('codec_name'), 'profile': v.get('profile'), 'pix_fmt': v.get('pix_fmt'), 'trc': v.get('color_transfer') or '', 'prim': v.get('color_primaries') or '', 'audio': [x.get('codec_name') for x in a]}


class Session:
    def __init__(s, sid, url, referer, info):
        s.id, s.url, s.referer, s.info = sid, url, referer, info
        s.nseg = int(math.ceil(info['duration'] / SEG))
        s.dir = tempfile.mkdtemp(prefix='hibc_')
        s.lock = threading.Condition(threading.RLock())
        s.done, s.proc = set(), None
        s.gen = s.gen_start = s.gen_next = 0
        s.last_req, s.latest, s.closed, s.err = 0, 0, False, ''
        s.t_open = time.time()

    # ---- the FFmpeg command of one conversion run (it continues segment after segment until it is stopped)
    def cmd(s, n, listfile):
        ff = find_exe('ffmpeg')
        if not ff:
            raise RuntimeError('ffmpeg was not found in the FFmpeg folder')
        t = n * SEG
        c = [ff, '-hide_banner', '-loglevel', 'error', '-nostdin']
        if t > 0:
            c += ['-ss', '%.3f' % t]
        c += in_args(s.url, s.referer)
        c += ['-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn']
        vf = []
        h = CFG.max_height
        if h and s.info['height'] > h:
            vf.append("scale=-2:%d" % h)
        trc, prim = s.info.get('trc', ''), s.info.get('prim', '')
        if trc in ('smpte2084', 'arib-std-b67'):
            # HDR (PQ / HLG): tone-map to normal SDR so colours are not washed out
            vf.append('zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv')
        elif prim == 'bt2020':
            vf.append('zscale=p=bt709:t=bt709:m=bt709:r=tv')
        vf.append('format=yuv420p')
        enc = CFG.encoder if CFG.encoder in ('libx264', 'h264_amf', 'h264_nvenc', 'h264_qsv') else 'libx264'
        c += ['-vf', ','.join(vf), '-c:v', enc]
        if enc == 'libx264':
            c += ['-preset', CFG.preset, '-crf', str(CFG.crf), '-profile:v', 'high']
        else:
            out_h = min(h, s.info['height']) if h else s.info['height']
            c += ['-b:v', '%dk' % (22000 if out_h > 1440 else 9000 if out_h > 720 else 4500)]
        c += ['-force_key_frames', 'expr:gte(t,n_forced*%d)' % SEG, '-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-ar', '48000']
        c += ['-muxdelay', '0', '-muxpreload', '0', '-output_ts_offset', '%.3f' % t,
              '-f', 'segment', '-segment_time', str(SEG), '-segment_format', 'mpegts', '-segment_start_number', str(n),
              '-segment_list', listfile, '-segment_list_type', 'flat', '-reset_timestamps', '0',
              os.path.join(s.dir, '%d.ts')]
        return c

    def _start(s, n):
        """(called with the lock held) stop the running conversion and start one at segment n"""
        if s.proc and s.proc.poll() is None:
            try:
                s.proc.kill()
            except Exception:
                pass
        s.gen += 1
        s.gen_start = s.gen_next = n
        s.err = ''
        listfile = os.path.join(s.dir, 'list_%d.txt' % s.gen)
        cmd = s.cmd(n, listfile)
        log('start', s.id, 'segment', n, 'gen', s.gen)
        s.proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, creationflags=NOWIN | LOWPRIO)
        threading.Thread(target=s._monitor, args=(s.gen, s.proc, listfile, n), daemon=True).start()

    def _monitor(s, gen, proc, listfile, start):
        seen, errbuf = 0, []
        t_start = time.time()
        def drain():
            try:
                for line in proc.stderr:
                    errbuf.append(line.decode('utf-8', 'replace').strip())
                    del errbuf[:-6]
            except Exception:
                pass
        threading.Thread(target=drain, daemon=True).start()
        final = False
        while True:
            time.sleep(0.12)
            with s.lock:
                if s.closed or s.gen != gen:
                    return
            names = []
            try:
                with open(listfile, 'r', encoding='utf-8') as f:
                    names = f.read().split()
            except Exception:
                pass
            with s.lock:
                for nm in names[seen:]:
                    m = re.match(r'^(\d+)\.ts$', nm)
                    if m:
                        s.done.add(int(m.group(1)))
                        if int(m.group(1)) - start < 3:
                            log('segment', m.group(1), 'ready %.1f s after the conversion started' % (time.time() - t_start))
                seen = len(names)
                s.gen_next = start + seen
                running = proc.poll() is None
                if not running and not final:
                    final = True
                    if proc.returncode not in (0, None) and seen == 0 and s.gen == gen:
                        s.err = ' | '.join(errbuf)[-300:] or ('ffmpeg stopped with code %s' % proc.returncode)
                        log('ffmpeg failed', s.id, s.err)
                # keep the work near the player: stop when far ahead, delete what is far behind
                if running and s.gen_next - s.last_req > LOOKAHEAD:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                for k in [k for k in s.done if k < s.last_req - KEEP_BEHIND]:
                    s.done.discard(k)
                    try:
                        os.remove(os.path.join(s.dir, '%d.ts' % k))
                    except Exception:
                        pass
                s.lock.notify_all()
                if final:
                    return

    def get_segment(s, n, timeout=120):
        if n < 0 or n >= s.nseg:
            return None
        path = os.path.join(s.dir, '%d.ts' % n)
        deadline = time.time() + timeout
        with s.lock:
            s.last_req = s.latest = n
            while not s.closed:
                if abs(s.latest - n) > RESTART_GAP:
                    return None         # the player has moved elsewhere (a seek): this request is out of date and must not restart the conversion
                if n in s.done:
                    if os.path.exists(path):
                        return path
                    s.done.discard(n)
                alive = s.proc is not None and s.proc.poll() is None
                if not (alive and s.gen_start <= n <= s.gen_next + RESTART_GAP):
                    if s.err and not alive and s.gen_start <= n <= s.gen_next + RESTART_GAP:
                        return None
                    try:
                        s._start(n)
                    except Exception as e:
                        s.err = str(e)[:200]
                        log('start failed', s.err)
                        return None
                left = deadline - time.time()
                if left <= 0:
                    return None
                s.lock.wait(min(0.4, left))
        return None

    def playlist(s):
        out = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:%d' % (SEG + 1), '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD']
        for i in range(s.nseg):
            d = min(SEG, s.info['duration'] - i * SEG)
            out += ['#EXTINF:%.3f,' % d, 'seg%d.ts' % i]
        out.append('#EXT-X-ENDLIST')
        return ('\n'.join(out) + '\n').encode('ascii')

    def close(s):
        with s.lock:
            s.closed = True
            try:
                if s.proc and s.proc.poll() is None:
                    s.proc.kill()
            except Exception:
                pass
            s.lock.notify_all()
        try:
            if s.proc:
                s.proc.wait(timeout=8)      # FFmpeg must have let go of the files before the folder can be deleted (Windows)
        except Exception:
            pass
        for _ in range(6):
            shutil.rmtree(s.dir, ignore_errors=True)
            if not os.path.isdir(s.dir):
                break
            time.sleep(0.3)


def clean_stale():
    """temporary folders left behind by a run that was killed (older than 10 minutes) are removed"""
    try:
        for d in glob.glob(os.path.join(tempfile.gettempdir(), 'hibc_*')):
            if os.path.isdir(d) and time.time() - os.path.getmtime(d) > 600:
                shutil.rmtree(d, ignore_errors=True)
    except Exception:
        pass


SESSIONS = {}
SLOCK = threading.Lock()
SRV = {'port': 0, 'token': secrets.token_urlsafe(18)}


def open_session(url, referer=''):
    url = clean_url(url)
    info = probe(url, referer)
    sid = secrets.token_hex(4)
    s = Session(sid, url, referer, info)
    with SLOCK:
        # a new video replaces the older ones: only the current one is worth the CPU
        for old in list(SESSIONS.values()):
            if time.time() - old.t_open > 2:
                old.close()
                SESSIONS.pop(old.id, None)
        SESSIONS[sid] = s
    base = 'http://127.0.0.1:%d/t/%s/s/%s/index.m3u8' % (SRV['port'], SRV['token'], sid)
    log('open', sid, url[:120], info)
    return {'ok': True, 'sid': sid, 'playlist': base, 'duration': info['duration'], 'video': {'w': info['width'], 'h': info['height'], 'fps': info['fps'], 'codec': info['codec'], 'profile': info['profile'], 'pix_fmt': info['pix_fmt']}, 'audio': info['audio'], 'segment': SEG}


def close_session(sid):
    with SLOCK:
        s = SESSIONS.pop(sid, None)
    if s:
        s.close()
    return {'ok': True}


def close_all():
    with SLOCK:
        for s in list(SESSIONS.values()):
            s.close()
        SESSIONS.clear()


atexit.register(close_all)
ROUTE = re.compile(r'^/t/([A-Za-z0-9_\-]+)/s/([0-9a-f]{8})/(index\.m3u8|seg(\d+)\.ts)$')


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'HIBCompanion/' + VERSION

    def log_message(self, *a):
        pass

    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'range')
        self.send_header('Cache-Control', 'no-store')

    def _plain(self, code, text=b''):
        self.send_response(code)
        self._cors()
        self.send_header('Content-Length', str(len(text)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(text)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        host = (self.headers.get('Host') or '').lower()
        if host not in ('127.0.0.1:%d' % SRV['port'], 'localhost:%d' % SRV['port']):   # blocks DNS-rebinding tricks
            return self._plain(403)
        m = ROUTE.match(self.path.split('?')[0])
        if not m or not secrets.compare_digest(m.group(1), SRV['token']):
            return self._plain(404)
        with SLOCK:
            s = SESSIONS.get(m.group(2))
        if not s:
            return self._plain(404)
        if m.group(3) == 'index.m3u8':
            body = s.playlist()
            self.send_response(200)
            self._cors()
            self.send_header('Content-Type', 'application/vnd.apple.mpegurl')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(body)
            return
        if int(m.group(4)) >= s.nseg:
            return self._plain(404)
        t_req = time.time()
        log('GET seg', m.group(4))
        path = s.get_segment(int(m.group(4)))
        log('seg', m.group(4), 'resolved' if path else 'REFUSED', '%.1f s after the request' % (time.time() - t_req))
        if not path:
            return self._plain(503, (s.err or 'segment not ready').encode('utf-8', 'replace')[:300])
        try:
            size = os.path.getsize(path)
            self.send_response(200)
            self._cors()
            self.send_header('Content-Type', 'video/mp2t')
            self.send_header('Content-Length', str(size))
            self.end_headers()
            if self.command != 'HEAD':
                with open(path, 'rb') as f:
                    shutil.copyfileobj(f, self.wfile, 262144)
                log('seg', m.group(4), 'sent %d bytes in %.1f s' % (size, time.time() - t_req))
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass


_JOB = []


def tie_children_to_me():
    """Windows: put this program in a job that is closed with it, so FFmpeg can never be left running if the companion (or the browser) is killed."""
    if os.name != 'nt':
        return
    try:
        import ctypes
        from ctypes import wintypes
        k = ctypes.windll.kernel32
        k.CreateJobObjectW.restype = wintypes.HANDLE
        k.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        k.GetCurrentProcess.restype = wintypes.HANDLE
        k.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        k.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]

        class BASIC(ctypes.Structure):
            _fields_ = [('PerProcessUserTimeLimit', ctypes.c_longlong), ('PerJobUserTimeLimit', ctypes.c_longlong), ('LimitFlags', wintypes.DWORD),
                        ('MinimumWorkingSetSize', ctypes.c_size_t), ('MaximumWorkingSetSize', ctypes.c_size_t), ('ActiveProcessLimit', wintypes.DWORD),
                        ('Affinity', ctypes.c_size_t), ('PriorityClass', wintypes.DWORD), ('SchedulingClass', wintypes.DWORD)]

        class IOC(ctypes.Structure):
            _fields_ = [(n, ctypes.c_ulonglong) for n in ('ReadOperationCount', 'WriteOperationCount', 'OtherOperationCount',
                                                          'ReadTransferCount', 'WriteTransferCount', 'OtherTransferCount')]

        class EXT(ctypes.Structure):
            _fields_ = [('Basic', BASIC), ('Io', IOC), ('ProcessMemoryLimit', ctypes.c_size_t), ('JobMemoryLimit', ctypes.c_size_t),
                        ('PeakProcessMemoryUsed', ctypes.c_size_t), ('PeakJobMemoryUsed', ctypes.c_size_t)]
        job = k.CreateJobObjectW(None, None)
        info = EXT()
        info.Basic.LimitFlags = 0x2000          # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        ok1 = k.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info))   # 9 = JobObjectExtendedLimitInformation
        ok2 = k.AssignProcessToJobObject(job, k.GetCurrentProcess())
        _JOB.append(job)
        log('job object', bool(ok1), bool(ok2))
    except Exception as e:
        log('job object failed', repr(e))


def start_server():
    clean_stale()
    tie_children_to_me()
    srv = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    srv.daemon_threads = True
    SRV['port'] = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    log('server on', SRV['port'])
    return srv


def hello():
    return {'ok': True, 'version': VERSION, 'features': ['stream', 'download', 'styled-subs'], 'ffmpeg': ffmpeg_info(),
            'config': {'ffmpeg_dir': CFG.ffmpeg_dir, 'max_height': CFG.max_height, 'encoder': CFG.encoder}}


def apply_config(m):
    if 'ffmpeg_dir' in m:
        d = str(m.get('ffmpeg_dir') or '').strip().strip('"')
        CFG.ffmpeg_dir = d if (not d or os.path.isdir(d)) else CFG.ffmpeg_dir
    if 'max_height' in m and str(m['max_height']).isdigit() and int(m['max_height']) in (0, 480, 720, 1080, 1440, 2160):
        CFG.max_height = int(m['max_height'])
    if m.get('encoder') in ('auto', 'libx264', 'h264_amf', 'h264_nvenc', 'h264_qsv'):
        CFG.encoder = m['encoder']
    return hello()


# ---------------------------------------------------------------- 1.1.0 DOWNLOAD: the HIB player's Download button saves the video it plays as ONE .mkv file
# (picture + sound + the subtitle tracks the user ticked) into the browser's download folder. FFmpeg COPIES the streams (no re-encoding, so it is about as fast
# as the network). The subtitles arrive as TEXT from HIB (it already has them), so they are never fetched again; they are written to a temporary folder.
DL_JOBS = {}
DL_LOCK = threading.Lock()
LANG3 = {'en': 'eng', 'ja': 'jpn', 'es': 'spa', 'pt': 'por', 'fr': 'fre', 'de': 'ger', 'it': 'ita', 'ru': 'rus', 'ar': 'ara', 'zh': 'chi', 'ko': 'kor',
         'id': 'ind', 'th': 'tha', 'vi': 'vie', 'pl': 'pol', 'tr': 'tur', 'nl': 'dut', 'ms': 'may', 'hi': 'hin', 'tl': 'tgl', 'fil': 'fil'}
_HLS_OPTS = []


def hls_input_opts():
    """HLS addresses without the usual file endings (/m/<code>?token, segments without .ts) are refused by newer FFmpeg unless allowed; only options this FFmpeg knows are used"""
    if _HLS_OPTS:
        return _HLS_OPTS[0]
    opts = []
    try:
        h = run([find_exe('ffmpeg'), '-hide_banner', '-h', 'demuxer=hls'], 15).stdout.decode('utf-8', 'replace')
        if 'allowed_extensions' in h:
            opts += ['-allowed_extensions', 'ALL']
        if 'allowed_segment_extensions' in h:
            opts += ['-allowed_segment_extensions', 'ALL']
        if 'extension_picky' in h:
            opts += ['-extension_picky', '0']
    except Exception:
        pass
    _HLS_OPTS.append(opts)
    return opts


def dl_in_args(url, referer, origin, hls):
    hdr = 'User-Agent: ' + UA + '\r\n'
    if referer and re.match(r'^https?://[^\s\x00-\x1f]+$', referer):
        hdr += 'Referer: ' + referer + '\r\n'
    if origin and re.match(r'^https?://[^\s/\x00-\x1f]+$', origin):
        hdr += 'Origin: ' + origin + '\r\n'
    a = ['-protocol_whitelist', 'http,https,tcp,tls,crypto', '-headers', hdr]
    if hls:
        a += hls_input_opts()
    return a + ['-i', clean_url(url)]


def local_input(part, out_dir):
    """a file the BROWSER has just saved (for hosts that refuse FFmpeg but serve the browser): only a file inside the download folder is accepted"""
    p = os.path.realpath(str(part.get('path') or ''))
    root = os.path.realpath(out_dir)
    if not (os.path.isfile(p) and os.path.commonpath([p, root]) == root):
        raise ValueError('the saved file is not in the download folder')
    return p, ['-protocol_whitelist', 'file', '-i', p]


def safe_name(s):
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', ' ', str(s or '')).strip().strip('.')
    s = re.sub(r'\s+', ' ', s)[:150]
    return s or 'video'


def downloads_dir():
    """the Windows Downloads folder of this user (the browser's own download folder is sent by HIB and wins)"""
    if os.name == 'nt':
        try:
            import winreg
            k = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders')
            v = winreg.QueryValueEx(k, '{374DE290-123F-4565-9164-39C4925E467B}')[0]
            v = os.path.expandvars(v)
            if os.path.isdir(v):
                return v
        except Exception:
            pass
    d = os.path.join(os.path.expanduser('~'), 'Downloads')
    return d if os.path.isdir(d) else os.path.expanduser('~')


# 1.2.0: SRT / WebVTT subtitles are turned into a STYLED ASS track (FFmpeg's own srt->ass gives no real style, and a plain SRT track is drawn with each player's
# rough default). 1.2.1: canvas 1920x1080, Arial Bold 58, white, a crisp thin dark-purple outline and a SOLID shadow offset down-right (the '3D' look the user
# picked, style L of docs\subtitle-style-compare-3d.png), 20 from the bottom and the sides so a long line stays on one row.
# Subtitles that already arrive as ASS keep their own styles. Change the look here.
ASS_STYLE = {'font': 'Arial', 'size': 58, 'bold': -1, 'outline': 2.5, 'shadow': 2.25, 'margin_lr': 20, 'margin_v': 20,
             'outline_colour': '&H00301020', 'shadow_colour': '&H00200A14'}   # ASS colours are &HAABBGGRR (00 = opaque)

def _ass_time(sec):
    cs = max(0, int(round(sec * 100)))
    return '%d:%02d:%02d.%02d' % (cs // 360000, cs // 6000 % 60, cs // 100 % 60, cs % 100)

_TS = re.compile(r'^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})(.*)$')

def _secs(t):
    t = t.replace(',', '.')
    parts = t.split(':')
    v = 0.0
    for x in parts:
        v = v * 60 + float(x)
    return v

def _ass_text(lines):
    t = '\n'.join(lines)
    keep = []
    def hold(mm):                                   # {\an8} and other ASS tags some SRT files carry
        keep.append(mm.group(0))
        return '\x01%d\x02' % (len(keep) - 1)
    t = re.sub(r'\{\\[^{}]*\}', hold, t)
    t = t.replace('{', '(').replace('}', ')')
    for tag, on in (('i', 'i'), ('b', 'b'), ('u', 'u'), ('s', 's')):
        t = re.sub(r'<%s(?:\.[^>]*)?>' % tag, '{\\\\%s1}' % on, t, flags=re.I)
        t = re.sub(r'</%s>' % tag, '{\\\\%s0}' % on, t, flags=re.I)
    t = re.sub(r'<[^>]*>', '', t)                   # voice, class, font, ruby... tags
    t = (t.replace('&nbsp;', '\\h').replace('&lt;', '<').replace('&gt;', '>').replace('&quot;', '"')
          .replace('&#39;', "'").replace('&amp;', '&'))
    t = re.sub(r'\x01(\d+)\x02', lambda mm: keep[int(mm.group(1))], t)
    t = '\\N'.join(x.strip() for x in t.split('\n') if x.strip())
    return t

def text_subs_to_ass(text, title=''):
    """SRT or WebVTT text -> a styled ASS file (text). Returns '' when no cue was found."""
    lines = text.lstrip('\ufeff').replace('\r\n', '\n').replace('\r', '\n').split('\n')
    events = []
    i = 0
    while i < len(lines):
        mm = _TS.match(lines[i])
        if not mm:
            i += 1
            continue
        start, end, settings = _secs(mm.group(1)), _secs(mm.group(2)), mm.group(3)
        i += 1
        body = []
        while i < len(lines) and lines[i].strip() and not _TS.match(lines[i]):
            body.append(lines[i])
            i += 1
        if body and _TS.match(lines[i] if i < len(lines) else '') and re.match(r'^\s*\d+\s*$', body[-1]):
            body.pop()                                # an SRT counter glued to the next cue
        t = _ass_text(body)
        if not t or end <= start:
            continue
        lm = re.search(r'\bline:\s*(-?\d+(?:\.\d+)?)(%?)', settings)
        if lm and '\\an' not in t:                    # a WebVTT cue placed near the top
            v = float(lm.group(1))
            if (lm.group(2) and v < 40) or (not lm.group(2) and 0 <= v < 5):
                t = '{\\an8}' + t
        events.append((start, end, t))
    if not events:
        return ''
    st = ASS_STYLE
    out = ['[Script Info]',
           '; Made by the HIB FFmpeg companion %s from SRT/WebVTT' % VERSION,
           'Title: ' + re.sub(r'[\r\n]+', ' ', str(title or ''))[:120],
           'ScriptType: v4.00+', 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', 'YCbCr Matrix: TV.709',
           'PlayResX: 1920', 'PlayResY: 1080', '',
           '[V4+ Styles]',
           'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, '
           'ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
           'Style: Default,%s,%s,&H00FFFFFF,&H000000FF,%s,%s,%d,0,0,0,100,100,0,0,1,%s,%s,2,%d,%d,%d,1'
           % (st['font'], st['size'], st['outline_colour'], st['shadow_colour'], st['bold'], st['outline'], st['shadow'], st['margin_lr'], st['margin_lr'], st['margin_v']),
           '',
           '[Events]',
           'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text']
    for start, end, t in sorted(events, key=lambda e: e[0]):
        out.append('Dialogue: 0,%s,%s,Default,,0,0,0,,%s' % (_ass_time(start), _ass_time(end), t))
    return '\n'.join(out) + '\n'

def dl_start(m):
    ff = find_exe('ffmpeg')
    if not ff:
        raise RuntimeError('ffmpeg was not found in the FFmpeg folder')
    video = m.get('video') or {}
    audio = m.get('audio') or None
    subs = [x for x in (m.get('subtitles') or []) if isinstance(x, dict) and isinstance(x.get('text'), str) and x['text'].strip()][:20]
    out_dir = str(m.get('dir') or '').strip()
    if not out_dir or not os.path.isdir(out_dir):
        out_dir = downloads_dir()
    inputs_to_delete = []

    def input_args(part):
        if part.get('path'):
            p, a = local_input(part, out_dir)
            if m.get('delete_inputs'):
                inputs_to_delete.append(p)
            return a
        return dl_in_args(part.get('url'), part.get('referer') or '', part.get('origin') or '', bool(part.get('hls')))
    base = safe_name(m.get('title'))
    out = os.path.join(out_dir, base + '.mkv')
    k = 2
    while os.path.exists(out) or os.path.exists(out + '.part'):
        out = os.path.join(out_dir, '%s (%d).mkv' % (base, k))
        k += 1
    jid = secrets.token_hex(4)
    work = tempfile.mkdtemp(prefix='hibc_dl_')
    c = [ff, '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats']
    c += input_args(video)
    n_in = 1
    maps = ['-map', '0:v:0']
    if audio and (audio.get('url') or audio.get('path')):
        c += input_args(audio)
        maps += ['-map', '1:a:0']
        n_in = 2
    else:
        maps += ['-map', '0:a:0?']
    meta = []
    for i, s in enumerate(subs):
        fmt = 'ass' if s.get('format') == 'ass' or re.match(r'^\s*\[Script Info\]', s['text'], re.I) else ('vtt' if s['text'].lstrip('﻿').startswith('WEBVTT') else 'srt')
        data = s['text']
        if fmt != 'ass':
            styled = text_subs_to_ass(data, m.get('title'))
            if styled:
                data, fmt = styled, 'ass'
        p = os.path.join(work, 'sub%d.%s' % (i, fmt))
        with open(p, 'wb') as f:                      # bytes: text mode would double the line breaks on Windows
            f.write(data.encode('utf-8'))
        c += ['-i', p]
        maps += ['-map', '%d:s:0' % n_in]
        lang = str(s.get('lang') or '').lower().split('-')[0]
        meta += ['-c:s:%d' % i, 'copy' if fmt == 'ass' else 'srt']
        if lang:
            meta += ['-metadata:s:s:%d' % i, 'language=' + LANG3.get(lang, lang if re.match(r'^[a-z]{3}$', lang) else 'und')]
        if s.get('label'):
            meta += ['-metadata:s:s:%d' % i, 'title=' + str(s['label'])[:80]]
        meta += ['-disposition:s:%d' % i, 'default' if i == 0 else '0']
        n_in += 1
    c += maps + ['-c:v', 'copy', '-c:a', 'copy'] + meta
    c += ['-metadata', 'title=' + base, '-f', 'matroska', out + '.part']
    job = {'id': jid, 'out': out, 'work': work, 'state': 'running', 'error': '', 'time': 0.0, 'size': 0,
           'duration': float(m.get('duration') or 0), 'started': time.time(), 'proc': None, 'cancel': False, 'delete': inputs_to_delete}
    log('download', jid, str(video.get('url') or video.get('path'))[:120], 'subs', len(subs), '->', out)
    job['proc'] = subprocess.Popen(c, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, creationflags=NOWIN | LOWPRIO)
    with DL_LOCK:
        DL_JOBS[jid] = job
    threading.Thread(target=dl_watch, args=(job,), daemon=True).start()
    return {'ok': True, 'job': jid, 'file': out}


def dl_watch(job):
    proc, errbuf = job['proc'], []

    def drain():
        try:
            for line in proc.stderr:
                errbuf.append(line.decode('utf-8', 'replace').strip())
                del errbuf[:-8]
        except Exception:
            pass
    threading.Thread(target=drain, daemon=True).start()
    try:
        for raw in proc.stdout:
            line = raw.decode('utf-8', 'replace').strip()
            if line.startswith('out_time_us=') or line.startswith('out_time_ms='):
                try:
                    job['time'] = max(job['time'], int(line.split('=', 1)[1]) / 1e6)
                except ValueError:
                    pass
            elif line.startswith('total_size='):
                try:
                    job['size'] = int(line.split('=', 1)[1])
                except ValueError:
                    pass
    except Exception:
        pass
    code = proc.wait()
    part = job['out'] + '.part'
    if job['cancel']:
        job['state'] = 'cancelled'
    elif code == 0 and os.path.exists(part) and os.path.getsize(part) > 0:
        try:
            os.replace(part, job['out'])
            job['state'] = 'done'
            job['size'] = os.path.getsize(job['out'])
            for p in job.get('delete') or []:      # the pieces the browser saved are now inside the .mkv
                try:
                    os.remove(p)
                except OSError:
                    pass
        except OSError as e:
            job['state'], job['error'] = 'failed', 'could not rename the finished file: ' + str(e)[:150]
    else:
        job['state'] = 'failed'
        job['error'] = (' | '.join(errbuf)[-400:]) or ('ffmpeg stopped with code %s' % code)
    if job['state'] != 'done':
        try:
            os.remove(part)
        except OSError:
            pass
    shutil.rmtree(job['work'], ignore_errors=True)
    log('download', job['id'], job['state'], job['error'][:300])


def dl_status(jid):
    with DL_LOCK:
        j = DL_JOBS.get(jid)
    if not j:
        return {'ok': False, 'error': 'unknown download'}
    return {'ok': True, 'state': j['state'], 'error': j['error'], 'time': j['time'], 'duration': j['duration'], 'size': j['size'], 'file': j['out'],
            'elapsed': time.time() - j['started']}


def dl_cancel(jid):
    with DL_LOCK:
        j = DL_JOBS.get(jid)
    if j and j['state'] == 'running':
        j['cancel'] = True
        try:
            j['proc'].kill()
        except Exception:
            pass
    return {'ok': True}


def dl_stop_all():
    """the browser went away (HIB closed): unfinished downloads are stopped and their .part files removed"""
    with DL_LOCK:
        jobs = [j for j in DL_JOBS.values() if j['state'] == 'running']
    for j in jobs:
        j['cancel'] = True
        try:
            j['proc'].kill()
            j['proc'].wait(timeout=8)
        except Exception:
            pass
        for p in (j['out'] + '.part',):
            try:
                os.remove(p)
            except OSError:
                pass


def handle(m):
    t = m.get('type')
    if t == 'hello' or t == 'ping':
        return hello()
    if t == 'config':
        return apply_config(m)
    if t == 'open':
        return open_session(m.get('url'), m.get('referer') or '')
    if t == 'close':
        return close_session(str(m.get('sid') or ''))
    if t == 'dl-start':
        return dl_start(m)
    if t == 'dl-status':
        return dl_status(str(m.get('job') or ''))
    if t == 'dl-cancel':
        return dl_cancel(str(m.get('job') or ''))
    return {'ok': False, 'error': 'unknown request'}


# ---------------------------------------------------------------- native messaging (the browser starts this program and talks to it through stdin / stdout)
OUT = threading.Lock()


def nm_send(obj):
    data = json.dumps(obj).encode('utf-8')
    with OUT:
        sys.stdout.buffer.write(struct.pack('<I', len(data)) + data)
        sys.stdout.buffer.flush()


def nm_loop():
    if os.name == 'nt':
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    start_server()
    log('native messaging host started', VERSION)
    while True:
        raw = sys.stdin.buffer.read(4)
        if len(raw) < 4:
            break
        n = struct.unpack('<I', raw)[0]
        if n > 1000000:
            break
        try:
            m = json.loads(sys.stdin.buffer.read(n).decode('utf-8'))
        except Exception:
            break

        def work(m=m):
            try:
                r = handle(m)
            except Exception as e:
                r = {'ok': False, 'error': str(e)[:300]}
                log('error', m.get('type'), repr(e))
            r['id'] = m.get('id')
            nm_send(r)
        threading.Thread(target=work, daemon=True).start()
    close_all()
    dl_stop_all()
    log('native messaging host stopped')


# ---------------------------------------------------------------- one-time setup for the current Windows user (registers this program with Firefox / Floorp)
HOST_NAME = 'hib_companion'
EXT_IDS = ['turboimagehost-imagus-bridge@local']
REG_KEY = r'Software\Mozilla\NativeMessagingHosts\hib_companion'


def install(ext_ids):
    if os.name != 'nt':
        print("Automatic setup is for Windows. On Linux / macOS place hib_companion_host.json in the browser's native-messaging folder.")
        return 1
    import winreg
    py = sys.executable
    if py.lower().endswith('pythonw.exe'):
        py = py[:-5] + '.exe'
    cmd = os.path.join(HERE, 'hib_companion.cmd')
    with open(cmd, 'w', encoding='utf-8', newline='') as f:
        f.write('@echo off\r\n"%s" "%s" %%*\r\n' % (py, os.path.join(HERE, 'hib_companion.py')))
    mp = os.path.join(HERE, 'hib_companion_host.json')
    with open(mp, 'w', encoding='utf-8') as f:
        json.dump({'name': HOST_NAME, 'description': 'HIB FFmpeg Companion (optional helper for the Host Imagus Bridge add-on)', 'path': cmd,
                   'type': 'stdio', 'allowed_extensions': ext_ids}, f, indent=1)
    k = winreg.CreateKey(winreg.HKEY_CURRENT_USER, REG_KEY)
    winreg.SetValue(k, '', winreg.REG_SZ, mp)
    winreg.CloseKey(k)
    print('Registered for this Windows user only (HKEY_CURRENT_USER\\' + REG_KEY + ').')
    print('Allowed add-on(s):', ', '.join(ext_ids))
    print('Python:', py)
    print('Next: open HIB > Tools > "FFmpeg companion", switch it on, type the folder that holds ffmpeg.exe and ffprobe.exe, press "Check".')
    return 0


def uninstall():
    if os.name == 'nt':
        import winreg
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, REG_KEY)
            print('Registration removed.')
        except FileNotFoundError:
            print('It was not registered.')
    for n in ('hib_companion.cmd', 'hib_companion_host.json'):
        try:
            os.remove(os.path.join(HERE, n))
        except OSError:
            pass
    return 0


def status():
    print('HIB FFmpeg Companion', VERSION)
    print('Python:', sys.executable)
    reg = None
    if os.name == 'nt':
        import winreg
        try:
            k = winreg.OpenKey(winreg.HKEY_CURRENT_USER, REG_KEY)
            reg = winreg.QueryValue(k, '')
        except OSError:
            pass
    print('Registered with the browser:', reg or 'no')
    i = ffmpeg_info()
    print('FFmpeg:', i.get('ffmpeg') or 'not found (next to this program, in a bin folder, or on the PATH)')
    print('FFprobe:', i.get('ffprobe') or 'not found')
    print('Encoders:', ', '.join(i.get('encoders') or []) or '-')
    return 0


def main(argv):
    if '--install' in argv:
        ids = list(EXT_IDS)
        if '--extension-id' in argv:
            ids.append(argv[argv.index('--extension-id') + 1])
        sys.exit(install(ids))
    if '--uninstall' in argv:
        sys.exit(uninstall())
    if '--status' in argv:
        sys.exit(status())
    if '--ffmpeg-dir' in argv:
        CFG.ffmpeg_dir = argv[argv.index('--ffmpeg-dir') + 1]
    if '--max-height' in argv:
        CFG.max_height = int(argv[argv.index('--max-height') + 1])
    if '--encoder' in argv:
        CFG.encoder = argv[argv.index('--encoder') + 1]
    if '--serve' in argv:
        start_server()
        print(json.dumps({'port': SRV['port'], 'token': SRV['token'], 'hello': hello()}), flush=True)
        if '--open' in argv:
            r = open_session(argv[argv.index('--open') + 1])
            print(json.dumps(r), flush=True)
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
        return
    nm_loop()


if __name__ == '__main__':
    main(sys.argv[1:])
