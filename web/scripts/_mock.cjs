const { chromium } = require('playwright');
const T=['trk_7mnpet2pvof2llhpcwattscf.3m5wq67ep2i2i','trk_ddcxkyi7s53vfyrbv2guajc7.3mehqszhezh23','trk_w7x22x56pgtta23uulbcahbo.3m7j2z4tmts2k','trk_zqngs5cvyewmfzifevacxunk.3mm3ewwef7s22'];
const full='/playlist/new?name=winter+biking&'+T.map(t=>'t='+t).join('&');
const only=process.argv[2];
(async()=>{const b=await chromium.launch({executablePath:'/usr/bin/google-chrome'});
const shot=async(path,w,h,name,scheme,fn,fullPage)=>{ if(only&&!name.match(only))return;
 const p=await b.newPage({viewport:{width:w,height:h},deviceScaleFactor:2,colorScheme:scheme,hasTouch:w<700,isMobile:w<700});
 p.on('response',r=>{if(r.status()>=400&&/image|media/.test(r.url()))console.log(name,r.status(),r.url().slice(0,170))});p.on('requestfailed',r=>{if(/image/.test(r.url()))console.log('F',r.url().slice(0,170),r.failure().errorText)});p.on('pageerror',e=>console.log(name,e.message));
 await p.addInitScript(()=>{const v=JSON.stringify({accent:'#ea3b2e',font:'comic-sans'});localStorage.setItem('plyr-next:prefs:active',v);localStorage.setItem('plyr-next:prefs',v)});
 await p.goto('http://localhost:4174'+path,{waitUntil:'domcontentloaded'});await p.waitForSelector(path.startsWith('/atlas')?'.adding':'.plus');
 await p.evaluate(()=>window.__plyrSetAuth('did:plc:xbtmt2zjwlrfegqvch7fboei'));await p.waitForTimeout(2500);
 if(fn){await fn(p);await p.waitForTimeout(1800)}
 await p.screenshot({path:`/tmp/shots/${name}.png`,fullPage:!!fullPage});await p.close()};
const jobs=[];
const zoomTap=async p=>{await p.evaluate(()=>{const c=document.querySelector('canvas');for(let i=0;i<9;i++)c.dispatchEvent(new KeyboardEvent('keydown',{key:'+',bubbles:true}))});await p.waitForTimeout(1500);
 for(let y=300;y<620&&!await p.locator('.adding strong').count();y+=22)for(let x=60;x<340&&!await p.locator('.adding strong').count();x+=22)await p.touchscreen.tap(x,y)};
for(const s of ['dark','light']){
 jobs.push(shot('/playlist/new',390,844,'empty-390-'+s,s));
 jobs.push(shot('/playlist/new?name=late+lofi',390,844,'name-390-'+s,s));
 jobs.push(shot(full,390,1180,'full-390-'+s,s));
 jobs.push(shot('/atlas?to=winter+biking',390,844,'atlas-390-'+s,s,zoomTap));
 jobs.push(shot(full,1440,900,'full-1440-'+s,s));}
await Promise.all(jobs);await b.close()})()
