import json,urllib.request
from urllib.parse import unquote
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
docs={}
class H(BaseHTTPRequestHandler):
    def out(s,c,b):
        b=json.dumps(b).encode(); s.send_response(c); s.send_header('content-type','application/json'); s.send_header('content-length',str(len(b))); s.end_headers(); s.wfile.write(b)
    def do_POST(s):
        op=json.loads(s.rfile.read(int(s.headers.get('content-length',0)))); did=unquote(s.path[1:])
        docs[did]=op; s.out(200,{})
    def do_GET(s):
        if s.path.startswith('/xrpc/'):
            try: return s.out(200,json.load(urllib.request.urlopen('https://pds.plyr.fm'+s.path,timeout=15)))
            except Exception as e: print('xrpc',s.path,e,flush=True); return s.out(502,{})
        did=unquote(s.path[1:]); 
        if did.endswith('/log/last'): return s.out(200,docs.get(did[:-9],{}))
        op=docs.get(did)
        if not op:
            try: d=json.load(urllib.request.urlopen('https://plc.directory/'+did,timeout=15))
            except Exception as e: print(did,e,flush=True); return s.out(404,{})
            for x in d['service']: x['serviceEndpoint']='http://127.0.0.1:5296'
            return s.out(200,d)
        s.out(200,{'@context':['https://www.w3.org/ns/did/v1'],'id':did,'alsoKnownAs':op['alsoKnownAs'],
          'verificationMethod':[{'id':did+'#'+k,'type':'Multikey','controller':did,'publicKeyMultibase':v.replace('did:key:','')} for k,v in op['verificationMethods'].items()],
          'service':[{'id':'#atproto_pds','type':'AtprotoPersonalDataServer','serviceEndpoint':'https://pds.fixture.test'}]})
    def log_message(s,*a): pass
ThreadingHTTPServer(('127.0.0.1',5296),H).serve_forever()
