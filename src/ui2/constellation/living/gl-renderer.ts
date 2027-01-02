/**
 * MP-WP43 and WP44: WebGL2 drawing, as in the prototype. Node numbers live in a
 * float texture, so the GPU works out every position from the time; only pulled
 * points are sent again (a second texture of offsets). Chats without notes are
 * drawn first, then the lines, then curated chats and suns.
 */
import { NODE_STRIDE, TILT, FILTERED_OUT } from "./layout.js";
import { FRESH_LINE, INNER_FROM_PX, INNER_FULL_PX, LINE_BOW, LINE_FROM_PX, LINE_FULL_PX, lineInstances } from "./lines.js";
import type { RendererFactory } from "./view.js";

const ROW = 256; // nodes per texture row, two texels each
const SEGMENTS = 20;
const f = (value: number): string => value.toFixed(3);

const COMMON = `#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D uNodes,uOffsets;uniform float uPhase,uZ,uDpr;uniform vec2 uCamera,uView;
vec4 texel(int id,int j){return texelFetch(uNodes,ivec2((id%${ROW})*2+j,id/${ROW}),0);}
vec2 place(int id){
  vec4 a=texel(id,0),b=texel(id,1);float turn=a.y+a.z*uPhase,own=b.x+b.y*uPhase;
  vec2 p=a.x*vec2(cos(turn),sin(turn))+a.w*vec2(cos(own),sin(own));p.y*=${TILT.toFixed(2)};
  return p+texelFetch(uOffsets,ivec2(id%${ROW},id/${ROW}),0).xy;
}
vec2 clip(vec2 p){vec2 s=(p-uCamera)*uZ*uDpr*2./uView;return vec2(s.x,-s.y);}
`;

const NODE_VERTEX = `${COMMON}
uniform float uRmax;uniform int uPass;
flat out float vPx,vAlpha,vDim;flat out int vState,vHue;out vec2 vU;
void main(){
  int id=gl_InstanceID;vec4 a=texel(id,0),b=texel(id,1);
  int kind=int(b.w+.5);vState=kind%8;vHue=kind/8;vDim=kind>=${FILTERED_OUT}?.12:1.;
  vec2 corner=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;vU=corner;
  float near=1.-clamp(a.x/max(uRmax,1.),0.,1.);vAlpha=.28+.72*near*near;
  float s=vState==0?clamp(b.z*uZ,.95,3.2)*(.75+.5*near):max(b.z*uZ,1.5);vPx=s*uDpr;
  vec2 off=(vState==0?0:1)==uPass?corner*s*4.*uDpr*2./uView:vec2(0);
  gl_Position=vec4(clip(place(id))+off,0,1);
}`;

const NODE_FRAGMENT = `#version 300 es
precision highp float;flat in float vPx,vAlpha,vDim;flat in int vState,vHue;in vec2 vU;out vec4 color;
uniform vec3 uRaw,uLive,uDead,uHues[8];uniform float uGlow;
void main(){
  float d=length(vU)*4.,aa=1.2/max(vPx,1.);
  float core=1.-smoothstep(1.-aa,1.+aa*.4,d);
  vec3 hue=uHues[vHue%8],c=mix(hue,uLive,.35);float a=core,g=0.;
  if(vState==0){c=mix(uRaw,uLive,vAlpha*vAlpha*.6);a=core*vAlpha;}
  else if(vState==1){g=exp(-d*d*.42)*.32;}
  else if(vState==2){a=core*(vU.x+vU.y>0.?.35:.95);g=exp(-d*d*.5)*.12;}
  else if(vState==3){c=uDead;float ring=smoothstep(1.55+aa,1.45,d)*smoothstep(1.05-aa,1.2,d);a=max(core*.35*step(d,.75),ring*.75);}
  else{c=mix(hue,vec3(1),.55);g=exp(-d*.95)*.75;}
  g*=uGlow;float edge=1.-smoothstep(3.2,4.,d);
  color=vec4(c*a+c*g*edge*(1.-a),a+g*edge*.35*(1.-a))*vDim;
}`;

const LINE_VERTEX = `${COMMON}
layout(location=0) in vec4 aLine;uniform float uFade;
flat out int vKind;flat out float vLength,vShow;out float vX,vSide;
void main(){
  int from=int(aLine.x),to=int(aLine.y);vKind=int(aLine.z)%${FRESH_LINE};
  float s=float(gl_VertexID>>1)/${SEGMENTS}.,side=float(gl_VertexID&1)*2.-1.;
  vec2 A=place(from),B=place(to),D=B-A;float len=length(D)+.001;
  vec2 C=(A+B)*.5+vec2(-D.y,D.x)*${/* @__PURE__ */ f(LINE_BOW)};
  vec2 p=mix(mix(A,C,s),mix(C,B,s),s),t=normalize(mix(C-A,B-C,s)+1e-4),n=vec2(-t.y,t.x);
  vX=s;vSide=side;vLength=len*uZ;
  vShow=smoothstep(${/* @__PURE__ */ f(LINE_FROM_PX)},${/* @__PURE__ */ f(LINE_FULL_PX)},vLength);
  if(aLine.w>=0.)vShow*=smoothstep(${/* @__PURE__ */ f(INNER_FROM_PX)},${/* @__PURE__ */ f(INNER_FULL_PX)},aLine.w*uZ);
  if(int(aLine.z)>=${FRESH_LINE})vShow*=uFade;
  if(vKind==4)p+=n*(mod(float(gl_VertexID>>1),2.)*2.-1.)*2.2*smoothstep(0.,.15,s)*smoothstep(1.,.85,s);
  float w=(vKind==0?.6:vKind==2?1.25:.9)*uDpr;
  vec2 offset=n*side*(w+.7)*2./uView;
  gl_Position=vec4(vShow>0.?clip(p)+vec2(offset.x,-offset.y):vec2(2),0,1);
}`;

const LINE_FRAGMENT = `#version 300 es
precision highp float;flat in int vKind;flat in float vLength,vShow;in float vX,vSide;out vec4 color;
uniform float uTime,uMove;uniform vec3 uLive,uDead,uHot,uContinues,uSupports,uConflicts;
void main(){
  vec3 c;float a,px=vX*vLength;
  if(vKind==0){c=uLive;a=.15;}
  else if(vKind==1){c=uContinues;a=.42+.5*uMove*smoothstep(.08,0.,abs(fract(vX-uTime*.22)-.5));}
  else if(vKind==2){c=mix(uDead,uHot,vX);a=mix(.75,.85,vX)*(vX<.55?step(.45,fract(px/8.)):1.);}
  else if(vKind==3){c=uSupports;a=.75*step(.55,fract(px/5.));}
  else{c=uConflicts;a=.7;}
  a*=vShow*(1.-smoothstep(.55,1.,abs(vSide))*.7);
  color=vec4(c*a,a);
}`;

function rgb(value: string): [number, number, number] {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(value);
  return hex ? [parseInt(hex[1]!, 16) / 255, parseInt(hex[2]!, 16) / 255, parseInt(hex[3]!, 16) / 255] : [0, 0, 0];
}

function build(context: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram | null {
  const program = context.createProgram()!;
  for (const [type, source] of [[context.VERTEX_SHADER, vertex], [context.FRAGMENT_SHADER, fragment]] as const) {
    const shader = context.createShader(type)!;
    context.shaderSource(shader, source);
    context.compileShader(shader);
    context.attachShader(program, shader);
    context.deleteShader(shader);
  }
  context.linkProgram(program);
  if (context.getProgramParameter(program, context.LINK_STATUS)) return program;
  context.deleteProgram(program);
  return null;
}

export const createGlRenderer: RendererFactory = (canvas, scene, colors, onLost) => {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const context = gl;

  const nodeProgram = build(context, NODE_VERTEX, NODE_FRAGMENT);
  const lineProgram = nodeProgram && build(context, LINE_VERTEX, LINE_FRAGMENT);
  if (!nodeProgram || !lineProgram) return null;

  const names = [
    "uNodes", "uOffsets", "uPhase", "uZ", "uDpr", "uCamera", "uView", "uRmax", "uPass", "uRaw", "uLive", "uDead",
    "uHues", "uGlow", "uTime", "uMove", "uHot", "uContinues", "uSupports", "uConflicts", "uFade",
  ] as const;
  const uniformsOf = (program: WebGLProgram) => Object.fromEntries(
    names.map((name) => [name, context.getUniformLocation(program, name)]),
  ) as Record<(typeof names)[number], WebGLUniformLocation | null>;
  const nodeUniforms = uniformsOf(nodeProgram);
  const lineUniforms = uniformsOf(lineProgram);

  const rows = Math.max(1, Math.ceil(scene.count / ROW));
  const texture = (unit: number, format: number, width: number, layout: number, data: Float32Array) => {
    const handle = context.createTexture()!;
    context.activeTexture(context.TEXTURE0 + unit);
    context.bindTexture(context.TEXTURE_2D, handle);
    context.texImage2D(context.TEXTURE_2D, 0, format, width, rows, 0, layout, context.FLOAT, data);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.NEAREST);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.NEAREST);
    return handle;
  };
  const padded = new Float32Array(rows * ROW * NODE_STRIDE);
  padded.set(scene.nodes);
  const nodeTexture = texture(0, context.RGBA32F, ROW * 2, context.RGBA, padded);
  padded.fill(0);
  const offsetTexture = texture(1, context.RG32F, ROW, context.RG, new Float32Array(rows * ROW * 2));

  const vertices = context.createVertexArray();
  const lineVertices = context.createVertexArray();
  const lineBuffer = context.createBuffer();
  const lines = lineInstances(scene);
  let lineCount = lines.length / 4;
  context.bindVertexArray(lineVertices);
  context.bindBuffer(context.ARRAY_BUFFER, lineBuffer);
  context.bufferData(context.ARRAY_BUFFER, lines, context.DYNAMIC_DRAW);
  context.enableVertexAttribArray(0);
  context.vertexAttribPointer(0, 4, context.FLOAT, false, 0, 0);
  context.vertexAttribDivisor(0, 1);
  context.bindVertexArray(null);

  context.enable(context.BLEND);
  context.blendFunc(context.ONE, context.ONE_MINUS_SRC_ALPHA);

  const lost = (event: Event) => {
    event.preventDefault();
    onLost();
  };
  canvas.addEventListener("webglcontextlost", lost);

  const ground = rgb(colors.ground);
  const hues = new Float32Array(colors.hues.flatMap(rgb));
  return {
    resize(width, height, dpr) {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    },
    draw(frame) {
      context.viewport(0, 0, canvas.width, canvas.height);
      context.clearColor(ground[0], ground[1], ground[2], 1);
      context.clear(context.COLOR_BUFFER_BIT);
      const use = (program: WebGLProgram, uniforms: typeof nodeUniforms) => {
        context.useProgram(program);
        context.uniform1i(uniforms.uNodes, 0);
        context.uniform1i(uniforms.uOffsets, 1);
        context.uniform1f(uniforms.uPhase, frame.phase);
        context.uniform1f(uniforms.uZ, frame.camera.z);
        context.uniform1f(uniforms.uDpr, frame.dpr);
        context.uniform2f(uniforms.uCamera, frame.camera.x, frame.camera.y);
        context.uniform2f(uniforms.uView, canvas.width, canvas.height);
        context.uniform3fv(uniforms.uLive, rgb(colors.live));
        context.uniform3fv(uniforms.uDead, rgb(colors.dead));
      };
      const points = (pass: number) => {
        use(nodeProgram, nodeUniforms);
        context.uniform1i(nodeUniforms.uPass, pass);
        context.uniform1f(nodeUniforms.uRmax, scene.rmax);
        context.uniform1f(nodeUniforms.uGlow, 1);
        context.uniform3fv(nodeUniforms.uRaw, rgb(colors.raw));
        context.uniform3fv(nodeUniforms.uHues, hues);
        context.bindVertexArray(vertices);
        context.drawArraysInstanced(context.TRIANGLE_STRIP, 0, 4, scene.count);
      };
      points(0);
      if (lineCount) {
        use(lineProgram, lineUniforms);
        context.uniform1f(lineUniforms.uTime, frame.phase);
        context.uniform1f(lineUniforms.uMove, 1);
        context.uniform1f(lineUniforms.uFade, frame.fade);
        context.uniform3fv(lineUniforms.uHot, rgb(colors.hot));
        context.uniform3fv(lineUniforms.uContinues, rgb(colors.continues));
        context.uniform3fv(lineUniforms.uSupports, rgb(colors.supports));
        context.uniform3fv(lineUniforms.uConflicts, rgb(colors.conflicts));
        context.bindVertexArray(lineVertices);
        context.drawArraysInstanced(context.TRIANGLE_STRIP, 0, (SEGMENTS + 1) * 2, lineCount);
      }
      points(1);
      context.bindVertexArray(null);
    },
    offsetsChanged(ids, offsets) {
      const touched = new Set<number>();
      for (const id of ids) touched.add(Math.floor(id / ROW));
      context.activeTexture(context.TEXTURE1);
      context.bindTexture(context.TEXTURE_2D, offsetTexture);
      const row = new Float32Array(ROW * 2);
      for (const y of touched) {
        row.fill(0);
        row.set(offsets.subarray(y * ROW * 2, (y + 1) * ROW * 2));
        context.texSubImage2D(context.TEXTURE_2D, 0, 0, y, ROW, 1, context.RG, context.FLOAT, row);
      }
    },
    filterChanged(ids, next) {
      const touched = new Set<number>();
      for (const id of ids) touched.add(Math.floor(id / ROW));
      context.activeTexture(context.TEXTURE0);
      context.bindTexture(context.TEXTURE_2D, nodeTexture);
      const row = new Float32Array(ROW * NODE_STRIDE);
      for (const y of touched) {
        row.fill(0);
        const start = y * ROW * NODE_STRIDE;
        row.set(next.nodes.subarray(start, start + ROW * NODE_STRIDE));
        context.texSubImage2D(context.TEXTURE_2D, 0, 0, y, ROW * 2, 1, context.RGBA, context.FLOAT, row);
      }
      row.fill(0);
      const updated = lineInstances(next);
      if (updated.length || lineCount) {
        context.bindBuffer(context.ARRAY_BUFFER, lineBuffer);
        if (updated.length / 4 === lineCount) {
          context.bufferSubData(context.ARRAY_BUFFER, 0, updated);
        } else {
          context.bufferData(context.ARRAY_BUFFER, updated, context.DYNAMIC_DRAW);
          lineCount = updated.length / 4;
        }
        context.bindBuffer(context.ARRAY_BUFFER, null);
      }
    },
    destroy() {
      canvas.removeEventListener("webglcontextlost", lost);
      context.deleteTexture(nodeTexture);
      context.deleteTexture(offsetTexture);
      context.deleteBuffer(lineBuffer);
      context.deleteVertexArray(vertices);
      context.deleteVertexArray(lineVertices);
      context.deleteProgram(nodeProgram);
      context.deleteProgram(lineProgram);
      context.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.width = 0;
      canvas.height = 0;
    },
  };
};
