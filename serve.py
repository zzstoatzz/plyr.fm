# a bare-bones host: 200 only, ignores Range, first byte after 175 ms, about `mbit` megabits a second
import sys,time,struct,math,http.server
n=19594556; tone=b''.join(struct.pack('<hh',v,v) for v in (int(6000*math.sin(2*math.pi*220*i/44100)) for i in range(44100)))
wav=bytes.fromhex('5249464660fd2a0157415645666d7420100000000100020044ac000010b1020004001000646174613cfd2a01')+(tone*(n//len(tone)+1))[:n]
assert len(wav)==19594600
class H(http.server.BaseHTTPRequestHandler):
  protocol_version='HTTP/1.1'
  def log_message(s,*a): pass
  def do_GET(s):
    mbit=float(s.path.strip('/').split('.')[0]); time.sleep(.175)
    s.send_response(200); s.send_header('content-type','audio/wav'); s.send_header('content-length',str(len(wav))); s.end_headers()
    c=65536
    try:
      for i in range(0,len(wav),c): s.wfile.write(wav[i:i+c]); time.sleep(c*8/mbit/1e6)
    except OSError: pass
http.server.ThreadingHTTPServer(('127.0.0.1',8123),H).serve_forever()
