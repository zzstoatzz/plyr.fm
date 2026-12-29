import { COS, SIN, type JamBowl } from '@plyr/next-core/jam-bowl';

/**
 * Draws a jam's bowl of glass marbles. Everything is worked out per pixel: light bends through each marble to the
 * picture inside it or to what's behind it, and each one mirrors the lamp, the bowl and its neighbors.
 *
 * Shaders work in view space (x right, y up, z towards you, px), where a marble is always a perfect circle.
 */
const MOST = 50, NEAR = 10;
/** how wide the bowl's rim is, in px */
export const RIM = 13;

const SCENE = `#version 300 es
precision highp float;
uniform vec3 bowl; // half width, half depth, height
uniform vec3 lamp; // towards the lamp, in the world
uniform vec4 view; // canvas width and height in px, then where the middle of the rim is
uniform float glowing[${MOST}];
uniform vec4 ball[${MOST}];
uniform vec3 tint[${MOST}];
const float S=${SIN.toFixed(6)}, C=${COS.toFixed(6)};
const float RIM=${RIM.toFixed(1)};
vec3 toWorld(vec3 v){return vec3(v.x,v.y*C+v.z*S,v.z*C-v.y*S);}
vec3 toView(vec3 w){return vec3(w.x,w.y*C-w.z*S,w.y*S+w.z*C);}
float floorAt(vec2 p){vec2 q=p/bowl.xy;q*=q;return bowl.z*(.45*(q.x+q.y)+.55*dot(q,q));}
vec3 floorNormal(vec2 p){vec2 q=p/bowl.xy;vec2 g=bowl.z*(.9*q+2.2*q*q*q)/bowl.xy;return normalize(vec3(-g.x,1.,-g.y));}
float rimAt(vec2 p){vec2 q=p/bowl.xy;q*=q;return .45*(q.x+q.y)+.55*dot(q,q);}
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f*=f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);}
float hash3(vec3 p){p=fract(p*vec3(.1031,.1130,.0973)+.17);p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);}
float noise3(vec3 p){vec3 i=floor(p),f=fract(p);f*=f*(3.-2.*f);
  return mix(mix(mix(hash3(i),hash3(i+vec3(1,0,0)),f.x),mix(hash3(i+vec3(0,1,0)),hash3(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash3(i+vec3(0,0,1)),hash3(i+vec3(1,0,1)),f.x),mix(hash3(i+vec3(0,1,1)),hash3(i+1.),f.x),f.y),f.z);}
// the lamp stands close by, so every marble sees it from its own side
vec3 sun;float around=1.,calm=1.;
vec3 sunFrom(vec3 p){return normalize(lamp*1.7*max(bowl.x,bowl.y)-vec3(p.x,p.y-bowl.z*.5,p.z));}
// the room: a lamp behind frosted glass, a few low lights, dark otherwise
vec3 room(vec3 d,float blur){
  vec3 c=mix(vec3(.004,.005,.01),vec3(.03,.032,.05),smoothstep(-.1,1.,d.y));
  vec3 side=normalize(cross(sun,vec3(0,1,0))),up=cross(side,sun);
  float f=dot(d,sun);
  if(f>0.){
    vec2 w=vec2(dot(d,side),dot(d,up))/f;
    // white hot in the middle, falling off softly inside its frame
    vec2 q=abs(w)-vec2(.13,.19)+.1;float box=length(max(q,0.))+min(max(q.x,q.y),0.)-.1;
    float hot=dot(w*vec2(9.,6.5),w*vec2(9.,6.5));
    c+=vec3(1.,.9,.76)*smoothstep(.045+blur,-.05-blur,box)*7.+vec3(1.,.96,.9)*110.*exp(-hot*2.6)+vec3(1.,.8,.55)*.12*exp(-hot*.3);
  }
  // low lights all round: seen through the edge of a marble they turn into thin bright arcs
  float turn=atan(d.x,-d.z);
  float low=exp(-pow((d.y-.2)/(.035+blur),2.)),high=exp(-pow((d.y-.52)/(.025+blur),2.));
  low*=around;high*=around;
  c+=low*(vec3(1.,.55,.24)*3.*smoothstep(.45,.6,sin(turn*2.+.9))+vec3(.4,.6,1.)*3.*smoothstep(.75,.85,sin(turn-.35)));
  c+=high*vec3(.8,.88,1.)*1.6*smoothstep(.55,.7,sin(turn*3.+1.7));
  return c;
}
vec3 glaze(vec2 p){
  vec2 k=mat2(.8,.6,-.6,.8)*p;float cloud=noise(k*.007)*.6+noise(p*.019+7.)*.4,e=rimAt(p);
  vec3 c=mix(vec3(.017,.024,.048),vec3(.027,.04,.075),smoothstep(.1,.9,cloud));
  // the glaze runs thin and rusty towards the lip
  c=mix(c,vec3(.12,.05,.022),smoothstep(.62,1.12,e+.22*(cloud-.5)));
  vec2 g=p/7.,i=floor(g);float h=hash(i);vec2 o=vec2(hash(i+9.),hash(i+4.))*.6+.2;
  float fleck=step(.72,h)*smoothstep(.13*h,.03,length(fract(g)-o));
  return mix(c,vec3(.34,.27,.19),fleck*.3*smoothstep(.55,.9,cloud));
}
`;

const LIGHT = `${SCENE}
uniform int count;
in vec2 at; out vec4 lit;
void main(){
  vec2 v=(at-view.zw)*vec2(1,1);
  float z=(bowl.z*C-(v.y+bowl.z*C))/S; vec3 p=vec3(v.x,bowl.z,z);
  if(rimAt(p.xz)>1.25){lit=vec4(1);return;}
  float s=0.;
  for(int i=0;i<5;i++){vec3 q=p-s*vec3(0,S,C);vec3 n=floorNormal(q.xz);s+=(q.y-floorAt(q.xz))/(S+n.z/n.y*C);}
  p-=s*vec3(0,S,C);
  vec3 n=floorNormal(p.xz);
  float shade=1.,open=1.; vec3 through=vec3(0);
  // the wall on the lamp's side keeps the light off what's below it
  for(int i=1;i<20;i++){vec3 q=p+lamp*bowl.z*.12*float(i);float e=rimAt(q.xz);shade=min(shade,1.-smoothstep(-.12,.2,(floorAt(q.xz)-q.y)/bowl.z)*smoothstep(1.15,.9,e));}
  float sun=shade;
  for(int i=0;i<count;i++){
    float r=ball[i].w; vec3 c=toWorld(ball[i].xyz)-p; float far=length(c);
    open*=1.-.9*pow(clamp(.5*(dot(n,c)/r+1.)/(far*far/(r*r)),0.,1.),1.6);open*=1.-.75*exp(-max(0.,far/r-1.)*16.);
    float along=dot(c,lamp); if(along<0.)continue;
    float off=sqrt(max(0.,far*far-along*along))/r, soft=.03+.07*along/r;
    float cover=1.-smoothstep(1.-soft*1.3,1.+soft,off);
    // glass gathers the light it stops into a bright spot in the middle of its own shadow
    float reach=along/r, tight=mix(.5,.13,smoothstep(.5,1.6,reach))+.22*smoothstep(1.7,4.,reach);
    shade*=1.-cover*.93;
    through+=cover*mix(vec3(1.,.93,.8),tint[i]*2.2,.75)*(.1+exp(-off*off/(tight*tight))/(tight*tight*7.)+.35*exp(-off*off*5.));
    through+=tint[i]*glowing[i]*2.6*exp(-far/r*.8);
  }
  float day=max(0.,dot(n,lamp));
  lit=vec4((vec3(1.,.84,.64)*3.*day*shade+through*sun*2.2*(.35+day)+vec3(.3,.38,.62)*.42*open*open)*mix(.4,1.,open),1.);
}`;

const TRACE = `
uniform sampler2D light;
vec3 lightAt(vec3 w){vec3 v=toView(w);return texture(light,(vec2(v.x,v.y-bowl.z*C)+view.zw)/view.xy).rgb;}
float line(float s,float w){return smoothstep(-w,w,s);}
vec3 finish(vec3 c){
  c=max(c,0.);c=mix(c,vec3(.62)+(1.-exp(-(c-.62)*1.5))*.4,step(.62,c));
  c=pow(c,vec3(1./2.2));return c+(hash(gl_FragCoord.xy)-.5)/140.;
}
`;

const BOWL = `${SCENE}${TRACE}
in vec2 at; out vec4 color;
void main(){
  sun=lamp;
  vec2 v=at-view.zw;
  vec3 top=vec3(v.x,bowl.z,-v.y/S);
  // how far inside the lip, in px
  float e=rimAt(top.xz);vec3 g=floorNormal(top.xz);float inside=(1.-e)*bowl.z/max(.001,length(g.xz)/g.y);
  float edge=max(length(vec2(dFdx(at.x),dFdy(at.y))),1e-3);
  float shown=line(inside+RIM,edge);
  float under=.42*exp(-max(0.,-inside-RIM)/16.)*smoothstep(.9,-.6,v.y/(bowl.y*S));
  if(shown<=0.){color=vec4(0,0,0,under);return;}
  vec3 V=vec3(0,S,C),p=top,n,c=vec3(0),lipside=vec3(0);float well=line(inside,edge);
  if(inside>-edge){
    if(inside<0.)p.xz+=normalize(g.xz+1e-5)*(.5-inside);
    float s=0.;
    for(int i=0;i<5;i++){vec3 q=p-s*V;vec3 m=floorNormal(q.xz);s+=(q.y-floorAt(q.xz))/(S+m.z/m.y*C);}
    p-=s*V;n=floorNormal(p.xz);
    n=normalize(n+vec3(noise(p.xz*.05)-.5,0,noise(p.xz*.05+31.)-.5)*.017);
    vec3 l=lightAt(p);
    c=glaze(p.xz)*l*1.35;
    float F=.035+.7*pow(1.-max(0.,dot(n,V)),5.);
    vec3 R=reflect(-V,n);float seen=smoothstep(0.,.8,dot(l,vec3(.35)));
    c+=(vec3(1.,.86,.68)*(1.1*pow(max(0.,dot(R,lamp)),18.)+5.*pow(max(0.,dot(R,lamp)),160.))+vec3(.42,.6,1.)*.5*pow(max(0.,dot(R,vec3(.8,.42,.42))),14.))*F*seen;
    c*=.5+.5*smoothstep(0.,18.,inside);
    lipside=c;
  }
  if(inside<edge){
    float across=(-inside/RIM)*2.-1.;vec2 out2=normalize(-g.xz+1e-5);
    n=normalize(vec3(out2.x*across,sqrt(max(.02,1.-across*across*.92)),out2.y*across));
    vec3 clay=mix(vec3(.15,.062,.027),vec3(.07,.045,.045),smoothstep(.3,.8,noise(top.xz*.035)));
    c=clay*(vec3(.16,.19,.28)+vec3(1.,.86,.66)*2.4*max(0.,dot(n,lamp)))+room(reflect(-V,n),.12)*(.035+.4*pow(1.-max(0.,dot(n,V)),4.));
  }
  c=mix(c,lipside,well);
  color=vec4(finish(c)*shown,shown+under*(1.-shown));
}`;

const GLASS = `${SCENE}${TRACE}
uniform int me; uniform int near[${NEAR}]; uniform int nears; uniform vec4 turn; uniform sampler2D picture;
uniform vec4 fade; // name's opacity, gone
in vec2 at; in vec2 unit; out vec4 color;
const float CORE=.6, BEND=1.5;
vec3 back(vec4 q,vec3 p){vec3 u=-q.xyz;vec3 t=2.*cross(u,p);return p+q.w*t+cross(u,t);}
// what a ray leaving this marble meets: a neighbor, the bowl or the room
vec3 trace(vec3 from,vec3 d){
  float best=1e9;int hit=-1;
  for(int i=0;i<nears;i++){
    vec4 b=ball[near[i]];vec3 o=from-b.xyz;float h=dot(o,d),q=h*h-dot(o,o)+b.w*b.w;
    if(q>0.&&h<0.){float t=-h-sqrt(q);if(t<best){best=t;hit=near[i];}}
  }
  vec3 w=toWorld(d);
  if(hit>=0){
    vec3 n=(from+d*best-ball[hit].xyz)/ball[hit].w;vec3 m=toWorld(n);
    float F=.04+.8*pow(1.-abs(dot(n,d)),4.);
    float face=abs(dot(n,d)),in1=smoothstep(.34,.52,face);
    vec3 body=tint[hit]*(.1+.8*max(0.,dot(m,lamp))+.6*pow(max(0.,-dot(m,lamp)),3.)+glowing[hit]*2.);
    return mix(tint[hit]*.05+vec3(.02,.022,.03),body,.15+.85*in1)*(.35+.65*smoothstep(-.7,.5,m.y))+room(reflect(w,m),.02)*F;
  }
  vec3 p=toWorld(from),air=room(w,.004);
  float down=max(.05,-w.y),t=max(0.,p.y-bowl.z*.2)/down;
  for(int i=0;i<5;i++)t=mix(t,max(0.,(p.y-floorAt(p.xz+w.xz*t))/down),.7);
  vec3 q=p+w*t;float e=rimAt(q.xz);q.y=floorAt(q.xz);
  vec3 held=vec3(q.x,0.,q.z)*min(1.,.95/sqrt(max(e,.01)));held.y=floorAt(held.xz);
  vec3 inside=glaze(held.xz)*lightAt(held)*2.4;
  // the lip catches the lamp all the way round, brightest across from it
  vec3 lip=mix(vec3(.5,.19,.07),vec3(1.,.62,.3),smoothstep(-.2,1.,-dot(normalize(q.xz+1e-3),normalize(lamp.xz))))*(.35+1.5*smoothstep(1.03,1.1,e)*smoothstep(1.2,1.12,e));
  lip=mix(inside,lip,calm);
  vec3 bowlSeen=mix(inside,lip,smoothstep(.96,1.03,e));
  return mix(bowlSeen,air,max(smoothstep(1.2,1.27,e),smoothstep(-.06,.03,w.y)));
}
void main(){
  float d2=dot(unit,unit);if(d2>1.06)discard;
  vec4 b=ball[me];float px=1./b.w;
  float shown=line(1.-sqrt(d2),px*.75*fwidth(at.x));if(shown<=0.)discard;
  vec3 n=vec3(unit,sqrt(max(0.,1.-min(d2,.9995))));if(d2>.9995)n=normalize(n);
  vec3 at3=b.xyz+n*b.w;
  // the near lip of the bowl stands in front of whoever leans on it
  vec3 lip=vec3(at3.x,bowl.z,(bowl.z*C-at3.y)/S);float e=rimAt(lip.xz);
  if(lip.z>0.&&e>1.&&lip.y*S+lip.z*C>at3.z){vec3 g=floorNormal(lip.xz);float inside=(1.-e)*bowl.z/max(.001,length(g.xz)/g.y);shown*=line(inside,1.);if(shown<=0.)discard;}
  sun=sunFrom(toWorld(b.xyz));
  vec3 L=toView(sun),mine=tint[me];
  vec3 dir=refract(vec3(0,0,-1),n,1./BEND);
  float h=dot(n,dir),near2=1.-h*h;
  // half in the shadow of whoever stands between it and the lamp
  float shade=1.;
  for(int i=0;i<nears;i++){vec4 o=ball[near[i]];vec3 k=o.xyz-at3;float along=dot(k,L);if(along>0.){float off=sqrt(max(0.,dot(k,k)-along*along))/o.w;shade*=1.-.55*smoothstep(1.12,.75,off);}}
  // straight through the clear glass around the picture
  vec3 far=n-2.*h*dir;vec3 out2=refract(dir,-far,BEND);if(dot(out2,out2)<.1)out2=reflect(dir,-far);
  // right at the edge a pixel takes in half the room: keep thin lines out of it
  calm=smoothstep(.12,.42,n.z);
  vec3 absorb=exp(-(1.-mine)*vec3(.5)*(-h));
  vec3 c=trace(b.xyz+far*b.w,out2)*absorb;
  // light the lamp sends in gathers on the far side
  float toward=max(0.,dot(far,-L)),gather=.04*pow(toward,3.)+2.8*pow(toward,18.);
  c+=mix(vec3(1.,.9,.75),mine*1.5,.65)*gather;
  float core=line(CORE*CORE-near2,.004+px*1.2);
  if(core>0.){
    float t=-h-sqrt(max(0.,CORE*CORE-near2));vec3 m=normalize(n+dir*t);
    vec3 l=back(turn,m);
    // milky streaks of the marble's own color wrap round behind the picture
    float tw=l.y*2.4;vec3 w3=vec3(l.x*cos(tw)-l.z*sin(tw),l.y*.55,l.x*sin(tw)+l.z*cos(tw))+mine*9.;float swirl=noise3(w3*2.4)*.8+noise3(w3*7.)*.2;
    vec3 body=mix(mine*mine*.4,mix(mine,vec3(1),.12),smoothstep(.4,.47,swirl));body=mix(body,mix(mine,vec3(1),.8),smoothstep(.55,.6,swirl)*smoothstep(.74,.66,swirl));body*=.55+.45*smoothstep(.0,.07,abs(swirl-.435));
    // wrapped round the ball, so glass magnifies the middle and squeezes the rest towards the edge
    float lean=acos(clamp(l.z,-1.,1.)),from=lean/1.42;vec2 uv=normalize(l.xy+1e-6)*from*.5+.5;
    vec4 pic=texture(picture,vec2(uv.x,1.-uv.y));vec3 skin=pow(pic.rgb,vec3(2.2));
    float front=smoothstep(1.,.95,from)*fade.x;
    vec3 paint=mix(body,skin,front*pic.a);
    float day=dot(m,L);
    float key=smoothstep(-.42,.8,day);key*=key*.45+.55;
    vec3 lightIn=vec3(.06,.075,.125)+vec3(1.,.9,.74)*1.75*key*shade+mix(vec3(1.),mine,.6)*vec3(1.,.72,.45)*.55*pow(max(0.,-day),4.);
    lightIn*=mix(.55,1.,smoothstep(-1.,.1,m.y))*mix(.5,1.,smoothstep(.1,.75,m.z));
    c=mix(c,paint*lightIn,core);

    // a hair of bright glass where the picture ends
    c+=mix(vec3(1),mine,.5)*.12*core*(1.-core)*4.*(.4+max(0.,dot(n,L)));
  }
  // where it touches others and the bowl, less light gets in
  float open=1.;
  for(int i=0;i<nears;i++){vec4 o=ball[near[i]];vec3 k=o.xyz-at3;float f=length(k)/o.w;open*=1.-.62*pow(clamp(.5*(dot(n,k)/o.w+1.)/(f*f),0.,1.),2.);
    c+=tint[near[i]]*glowing[near[i]]*.9*max(0.,dot(n,normalize(k)))/(f*f);}
  vec3 w=toWorld(n),p=toWorld(at3);
  float gap=max(0.,p.y-floorAt(p.xz))/b.w;open*=1.-.55*exp(-gap*3.4)*max(0.,-w.y+.35);
  c*=mix(.3,1.,open);
  c+=mine*glowing[me]*(.35+.9*pow(1.-n.z,2.));
  // lit from behind, the edge on the lamp's side catches fire
  float side=max(0.,dot(normalize(n.xy+1e-4),normalize(L.xy)));
  c+=vec3(1.,.8,.55)*pow(1.-n.z,9.)*pow(side,8.)*3.*open*shade;
  float F=.04+.96*pow(1.-n.z,5.);
  // neighbors mirror in the edge only: on a face they'd read as smudges
  vec3 off=reflect(vec3(0,0,-1),n);float edge=smoothstep(.25,.6,1.-n.z);
  around=.12+.88*edge;vec3 mirror=room(toWorld(off),.004);around=1.;if(edge>0.)mirror=mix(mirror,trace(at3,off),edge);
  c=mix(c,mirror,F*mix(.45,1.,open));
  // a few bubbles, each a speck with a bright side
  vec3 deep=back(turn,n+dir*.3)*6.+mine*31.;vec3 cell=floor(deep);float some=hash3(cell);
  if(some>.94){vec3 o=fract(deep)-.5;float size=.05+.09*fract(some*97.),d=length(o)/size;c+=vec3(1.,.95,.85)*smoothstep(1.,.7,d)*(.03+.5*smoothstep(.4,.9,dot(normalize(o+1e-4),L)));}
  // a faint second lamp, off the inside of the far wall
  vec3 inner=reflect(dir,-far);c+=room(toWorld(inner),.12)*.006*(1.-F);
  color=vec4(finish(c)*shown,shown);
}`;

const NAME = `#version 300 es
precision mediump float;uniform sampler2D picture;uniform vec4 fade;in vec2 unit;out vec4 color;
void main(){color=texture(picture,vec2(unit.x*.5+.5,.5-unit.y*.5))*fade.x;}`;

// a square of pixels around `box` (center, half size), in canvas px from the bottom left
const CORNERS = `#version 300 es
uniform vec4 box;uniform vec2 canvas;out vec2 at;out vec2 unit;
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;unit=c*1.03;at=box.xy+box.zw*unit;gl_Position=vec4(at/canvas*2.-1.,0,1);}`;

interface Skin { picture: WebGLTexture; tint: [number, number, number]; letter: boolean; name?: { up: number; side: number; texture: WebGLTexture; width: number; height: number; widest: number; draw: (widest: number) => [HTMLCanvasElement, number, number] } }
/** Where on a marble its name can go, best first: how far up from the middle, and to the side. */
const SPOTS = [[-0.52, 0], [-0.36, 0], [-0.36, -0.3], [-0.36, 0.3], [-0.12, -0.35], [-0.12, 0.35], [0, 0]] as const;
type Program = { program: WebGLProgram; at: (name: string) => WebGLUniformLocation | null };

/** Nobody's picture sits perfectly straight: each marble rests at its own slight angle. */
function leaning(id: string, [x, y, z, w]: readonly [number, number, number, number]) {
  let sum = 0; for (const letter of id) sum = (sum * 31 + letter.charCodeAt(0)) % 997;
  const angle = (sum / 996 - 0.5) * 0.24, s = Math.sin(angle / 2), c = Math.cos(angle / 2);
  return [x * c + y * s, y * c - x * s, z * c + w * s, w * c - z * s] as const;
}

export class MarbleView {
  readonly #gl: WebGL2RenderingContext;
  readonly #light: Program; readonly #bowl: Program; readonly #glass: Program; readonly #name: Program;
  readonly #lightmap: WebGLTexture; readonly #buffer: WebGLFramebuffer;
  readonly #skins = new Map<string, Skin>();
  readonly #balls = new Float32Array(MOST * 4); readonly #tints = new Float32Array(MOST * 3); readonly #glows = new Float32Array(MOST);
  #width = 1; #height = 1; #middleX = 0; #middleY = 0;
  /** canvas pixels for each px: at most 2, less on a device that can't keep up */
  scale = 1;

  private constructor(readonly canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#light = this.#program(LIGHT); this.#bowl = this.#program(BOWL); this.#glass = this.#program(GLASS); this.#name = this.#program(NAME);
    this.#lightmap = this.#texture(); this.#buffer = gl.createFramebuffer();
    gl.bindVertexArray(gl.createVertexArray());
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  /** Nothing if this browser can't draw it. */
  static on(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
    if (!gl) return;
    try { return new MarbleView(canvas, gl); } catch (cause) { console.warn('marbles', cause); return; }
  }

  #program(fragment: string): Program {
    const gl = this.#gl, program = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, CORNERS], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(kind)!; gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'program');
    const known = new Map<string, WebGLUniformLocation | null>();
    return { program, at: name => { let place = known.get(name); if (place === undefined) known.set(name, place = gl.getUniformLocation(program, name)); return place; } };
  }
  #texture() {
    const gl = this.#gl, texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    return texture;
  }

  /** `middleX`, `middleY`: the middle of the bowl's rim, from the canvas's top left. */
  resize(width: number, height: number, middleX: number, middleY: number) {
    const gl = this.#gl;
    this.#width = width; this.#height = height; this.#middleX = middleX; this.#middleY = height - middleY;
    this.canvas.width = Math.round(width * this.scale); this.canvas.height = Math.round(height * this.scale);
    const wide = Math.ceil(width / 3), high = Math.ceil(height / 3), half = gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float');
    gl.bindTexture(gl.TEXTURE_2D, this.#lightmap);
    if (half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, wide, high, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, wide, high, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.#lightmap, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** What's inside someone's marble: their picture, or the first letter of their name. */
  skin(id: string, picture: HTMLCanvasElement, tint: [number, number, number], letter: boolean) {
    const gl = this.#gl, skin = this.#skins.get(id) ?? { picture: this.#texture(), tint, letter };
    skin.tint = tint; skin.letter = letter;
    gl.bindTexture(gl.TEXTURE_2D, skin.picture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    this.#skins.set(id, skin);
  }
  has(id: string) { return this.#skins.has(id); }
  /** A name to show over the marble. `draw` gives it at most so many px wide, and says how big it came out. */
  name(id: string, draw: NonNullable<Skin['name']>['draw']) { const skin = this.#skins.get(id); if (skin) skin.name = { ...(skin.name ?? { texture: this.#texture(), up: NaN, side: 0 }), draw, widest: 0, width: 0, height: 0 }; }
  #write(name: NonNullable<Skin['name']>, r: number) {
    // a new one only once the marble has clearly changed size
    if (name.widest && name.widest < r * 1.75 && name.widest > r * 1.1) return;
    const gl = this.#gl, { texture } = name;
    name.widest = Math.round(r * 1.45);
    const [drawn, width, height] = name.draw(name.widest);
    name.width = width; name.height = height;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawn); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  draw(world: JamBowl, lamp: readonly [number, number, number]) {
    const gl = this.#gl, { a, b, height } = world.bowl, lift = height * COS;
    const all = world.marbles.slice(0, MOST).map(m => ({ m, x: m.x, y: m.y * COS - m.z * SIN, z: m.y * SIN + m.z * COS })).sort((one, two) => one.z - two.z);
    all.forEach(({ m, x, y, z }, at) => {
      this.#balls.set([x, y, z, m.r], at * 4); this.#tints.set(this.#skins.get(m.id)?.tint ?? [0.5, 0.5, 0.55], at * 3); this.#glows[at] = m.glow;
    });
    const use = ({ program, at }: Program) => {
      gl.useProgram(program);
      gl.uniform3f(at('bowl'), a, b, height); gl.uniform3f(at('lamp'), ...lamp);
      gl.uniform4f(at('view'), this.#width, this.#height, this.#middleX, this.#middleY); gl.uniform2f(at('canvas'), this.#width, this.#height);
      gl.uniform4fv(at('ball'), this.#balls); gl.uniform3fv(at('tint'), this.#tints); gl.uniform1fv(at('glowing'), this.#glows);
      gl.uniform1i(at('light'), 1); gl.uniform1i(at('picture'), 0);
    };
    const whole = (at: Program['at']) => { gl.uniform4f(at('box'), this.#width / 2, this.#height / 2, this.#width / 2, this.#height / 2); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); };

    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#buffer); gl.viewport(0, 0, Math.ceil(this.#width / 3), Math.ceil(this.#height / 3)); gl.disable(gl.BLEND);
    use(this.#light); gl.uniform1i(this.#light.at('count'), all.length); whole(this.#light.at);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, this.#lightmap); gl.activeTexture(gl.TEXTURE0);
    use(this.#bowl); whole(this.#bowl.at);

    gl.enable(gl.BLEND);
    const boxFor = (x: number, y: number): [number, number] => [this.#middleX + x, this.#middleY + y - lift];
    all.forEach(({ m, x, y, z }, at) => {
      const skin = this.#skins.get(m.id);
      if (!skin) return;
      const near = all.map((other, index) => ({ index, gap: Math.hypot(other.x - x, other.y - y, other.z - z) - other.m.r })).filter(({ index, gap }) => index !== at && gap < m.r * 4)
        .sort((one, two) => one.gap - two.gap).slice(0, NEAR).map(({ index }) => index);
      const place = this.#glass.at;
      use(this.#glass);
      gl.uniform1i(place('me'), at); gl.uniform1i(place('nears'), near.length); if (near.length) gl.uniform1iv(place('near'), near);
      gl.uniform4f(place('turn'), ...leaning(m.id, m.q)); gl.uniform4f(place('box'), ...boxFor(x, y), m.r, m.r);
      const wide = Math.min(1, Math.max(0, (m.r - 30) / 8));
      // the letter is for marbles too small to carry a name
      gl.uniform4f(place('fade'), skin.letter && skin.name ? 1 - wide : 1, 0, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, skin.picture); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      const speed = Math.hypot(m.vx, m.vy, m.vz), shown = wide * Math.min(1, Math.max(0, 1.4 - speed / 260));
      if (!skin.name || !shown || m.leaving) return;
      this.#write(skin.name, m.r);
      const { texture, width, height: high } = skin.name;
      // as low as it can sit without whoever is in front covering it
      const front = all.slice(at + 1), { name } = skin;
      const clear = ([up, side]: readonly number[]) => front.every(o => [-0.42, 0, 0.42].every(part => Math.hypot(o.x - x - part * width - side * m.r, o.y - y - up * m.r) > o.m.r + high * 0.3));
      const spot = SPOTS.find(clear);
      if (!spot) { name.up = NaN; return; }
      if (Number.isNaN(name.up)) [name.up, name.side] = spot;
      else { name.up += (spot[0] - name.up) * 0.08; name.side += (spot[1] - name.side) * 0.08; }
      use(this.#name);
      gl.uniform4f(this.#name.at('box'), ...boxFor(x + m.r * name.side, y + m.r * name.up), width / 2, high / 2); gl.uniform4f(this.#name.at('fade'), shown, 0, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, texture); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });
  }

  destroy() { this.#gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
