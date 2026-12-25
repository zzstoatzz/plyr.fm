const fs=require('node:fs/promises');
const path=require('node:path');
const pds='http://localhost:5197';
async function xrpc(method, data, token) {
 const r = await fetch(pds+'/xrpc/'+method,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(data)});
 const body=await r.json();
 if(!r.ok) throw Error(method+': '+(body.error||r.status)+' '+(body.message||''));
 return body;
}

async function fixtureAccounts(names) {
 const accounts={};
 for(const name of names) {
  const handle=name+'.test';
  const pass='fixture-only-password';
  let a;
  try {a=await xrpc('com.atproto.server.createAccount',{handle,email:name+'@example.test',password:pass});}
  catch(e) {if(!e.message.includes('account already exists')) throw e;console.log('Reusing disposable fixture account');a=await xrpc('com.atproto.server.createSession',{identifier:handle,password:pass});}
  accounts[handle]={did:a.did,pass};
 }

 return accounts;
}
async function fixturePage(browser,accounts,options={}) {
  const origin=options.origin||'https://plyr.fm';
  const context=await browser.newContext(options.context);
  // Made-up accounts mean nothing to the real queue service, and asking it sets off its alerts. A check answers what it needs over this.
  await context.route('https://jams.next.plyr.fm/**',route=>route.fulfill({status:503,json:{},headers:{'access-control-allow-origin':origin}}));
  const dist = process.env.NEXT_WEB_FIXTURE_HOSTED === '1' ? undefined : options.dist;
  if(dist) await context.route(origin+'/**',async route=>{
   const pathname=decodeURIComponent(new URL(route.request().url()).pathname);
   let file=path.join(dist,pathname);
   try{if(!(await fs.stat(file)).isFile()) throw Error();}catch{if(pathname.endsWith('.js')) console.log('Missing JS asset',pathname);file=path.join(dist,'index.html');}
   const type=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.json')?'application/json':file.endsWith('.png')?'image/png':file.endsWith('.jpg')?'image/jpeg':file.endsWith('.ttf')?'font/ttf':file.endsWith('.woff2')?'font/woff2':'text/html';
   await route.fulfill({body:await fs.readFile(file),contentType:type});
  });
  await context.route('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?*',async route=>{
   const h=new URL(route.request().url()).searchParams.get('handle');
   await route.fulfill({json:{did:accounts[h].did},headers:{'access-control-allow-origin':'*'}});
  });
  await context.route('https://plc.directory/**',async route=>{
   const did=decodeURIComponent(new URL(route.request().url()).pathname.slice(1));
   const response=await fetch('http://127.0.0.1:5296/'+did);
   await route.fulfill({status:response.status,json:await response.json(),headers:{'access-control-allow-origin':'*'}});
  });
  await context.route('https://pds.fixture.test/**',async route=>{
   const req=route.request();
   const url=new URL(req.url());
   const headers=await req.allHeaders();
   delete headers.host;
   headers['sec-fetch-site'] ??= url.pathname === '/oauth/authorize' && req.isNavigationRequest() ? 'cross-site' : 'same-origin';
   headers['x-forwarded-proto'] = 'https';
   delete headers['content-length'];
   const response=await fetch('http://localhost:5197'+url.pathname+url.search,{
    method:req.method(),headers,body:req.postDataBuffer() ?? undefined,redirect:'manual'
   });
   options.onPdsResponse?.(url.pathname,response.status);
   if(response.ok && options.discardPdsResponse?.(url.pathname)) { await response.arrayBuffer(); await route.abort('failed'); return; }
   const location=response.headers.get('location');
   const destination=location ? new URL(location, url) : undefined;
   if ([302, 303].includes(response.status) && destination && [origin, url.origin].includes(destination.origin)) {
    const cookie=response.headers.get('set-cookie');
    await route.fulfill({status:200,contentType:'text/html',headers:cookie?{'set-cookie':cookie}:{},body:'<script>location.replace('+JSON.stringify(destination.href)+')</script>'});
    return;
   }
   const out=Object.fromEntries(response.headers);
   delete out['content-encoding'];
   delete out['content-length'];
   await route.fulfill({status:response.status,body:Buffer.from(await response.arrayBuffer()),headers:out});
  });
  if(options.preferences) await context.addInitScript(({prefs,once})=>{if(!once||!localStorage.getItem('plyr-next:prefs'))localStorage.setItem('plyr-next:prefs',JSON.stringify(prefs));},{prefs:options.preferences,once:options.seedPreferencesOnce});
  if(options.blockMetricWrites !== false || origin !== 'https://plyr.fm') await context.route('https://api.plyr.fm/**', async route => {
   const request=route.request();
   if(options.blockMetricWrites !== false && request.method()==='POST') return route.abort();
   if(origin==='https://plyr.fm') return route.fallback();
   if(request.method()==='OPTIONS') return route.fulfill({status:204,headers:{'access-control-allow-origin':origin,'access-control-allow-methods':'GET, HEAD, OPTIONS'}});
   if(!['GET','HEAD'].includes(request.method())) return route.fallback();
   const response=await fetch(request.url(),{method:request.method(),headers:{origin:'https://plyr.fm'}});
   const headers=Object.fromEntries(response.headers);
   delete headers['content-encoding'];delete headers['content-length'];
   headers['access-control-allow-origin']=origin;
   await route.fulfill({status:response.status,headers,body:Buffer.from(await response.arrayBuffer())});
  });
  await context.addInitScript(()=>{ const Original=window.Audio; window.jamAudio=[]; window.Audio=class extends Original { constructor(...args){super(...args);window.jamAudio.push(this);} }; });
  const page=await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('framenavigated',frame=>{if(frame===page.mainFrame()){const u=new URL(frame.url()); console.log('nav',u.origin+u.pathname,u.hash?'fragment':'');}});
  page.on('pageerror',error=>console.log('pageerror',error.message));
  page.on('requestfailed',request=>console.log('network failure',new URL(request.url()).origin+new URL(request.url()).pathname,request.failure().errorText));


 return {page,context};
}
async function authorizeFixture(page,accounts,handle) {
  await page.getByLabel('your handle').fill(handle);
  await page.getByRole('button',{name:/^(sign in|continue at .+)$/i}).last().click();
  await page.waitForURL('https://pds.fixture.test/**').catch(async error => { console.log(await page.locator('body').innerText()); throw error; });
  const password = page.locator('input[name=password]');
  if (!await password.isVisible()) {
    const showPassword = page.getByRole('link', { name: 'Use password' });
    if (await showPassword.isVisible()) await showPassword.click();
  }
  await password.fill(accounts[handle].pass);
  const providerSignIn = page.getByRole('button', { name: 'Sign in', exact: true });
  if (await providerSignIn.isVisible()) await providerSignIn.click();
  await page.getByRole('button',{name:/^authorize$/i}).click();

}
module.exports={fixtureAccounts,fixturePage,authorizeFixture};
