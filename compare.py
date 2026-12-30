# lines the recording up with the decoded file, second by second, and says how far apart they are
import subprocess, sys
import numpy as np
start = float(sys.argv[1]); sr = 48000
def read(args): return np.frombuffer(subprocess.run(['ffmpeg','-v','error',*args,'-ac','1','-ar',str(sr),'-f','f32le','-'],stdout=subprocess.PIPE,check=True).stdout,dtype='<f4')
rec = read(['-i','rec.wav']); ref = read(['-i','track.mp3'])
print('recorded %.1fs, loudest %.3f' % (len(rec)/sr, np.abs(rec).max() if len(rec) else 0))
if not len(rec) or np.abs(rec).max() < 1e-3: sys.exit('NOTHING RECORDED')
def lag(a, b):  # where a sits inside b
    n = 1 << int(np.ceil(np.log2(len(a)+len(b))))
    c = np.fft.irfft(np.fft.rfft(b,n)*np.conj(np.fft.rfft(a,n)),n)[:len(b)-len(a)+1]
    return int(np.argmax(np.abs(c)))
on = int(np.argmax(np.abs(rec) > 0.01)) + 2*sr
lo = max(0, int((start-5)*sr))
at = lo + lag(rec[on:on+5*sr], ref[lo:lo+60*sr])
print('recording second %.2f is track second %.3f' % (on/sr, at/sr))
bad = []; moves = 0; p, q = on, at; checked = 0
while p + sr <= len(rec) and q + sr + 4800 <= len(ref):
    a = rec[p:p+sr].astype('f8')
    def miss(shift):
        b = ref[q+shift:q+shift+sr].astype('f8'); g = (a@b)/max(b@b,1e-9)
        return 10*np.log10(((a-g*b)@(a-g*b)+1e-9)/(a@a+1e-9))
    d = miss(0)
    if d > -15:
        s = lag(a, ref[q-4800:q+sr+4800]) - 4800
        if s and miss(s) < d - 3: moves += 1; print('slipped %d samples at track %.2f' % (s, q/sr)); q += s; d = miss(0)
    checked += 1
    if d > -15: bad.append((q/sr, d))
    p += sr; q += sr
print('checked %d seconds to track %.0f, slips %d, seconds that differ %d' % (checked, q/sr, moves, len(bad)))
for t, d in bad[:80]: print('  %d:%05.2f differs %.1f dB' % (t//60, t%60, d))
