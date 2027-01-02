/**
 * MP-WP43: WebGL2 drawing, as in the prototype. Node numbers live in a float
 * texture, so the GPU works out every position from the time; only pulled
 * points are sent again (a second texture of offsets).
 */
import { NODE_STRIDE, TILT } from "./layout.js";
import type { RendererFactory } from "./view.js";

const ROW = 256; // nodes per texture row, two texels each

const VERTEX = `#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D uNodes,uOffsets;uniform float uPhase,uZ,uDpr,uRmax;uniform vec2 uCamera,uView;
flat out float vPx,vAlpha;out vec2 vU;
void main(){
  int id=gl_InstanceID;ivec2 at=ivec2(id%${ROW},id/${ROW});
  vec4 a=texelFetch(uNodes,ivec2(at.x*2,at.y),0),b=texelFetch(uNodes,ivec2(at.x*2+1,at.y),0);
  float turn=a.y+a.z*uPhase,own=b.x+b.y*uPhase;
  vec2 p=a.x*vec2(cos(turn),sin(turn))+a.w*vec2(cos(own),sin(own));p.y*=${TILT.toFixed(2)};
  p+=texelFetch(uOffsets,at,0).xy;
  vec2 corner=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;vU=corner;
  float near=1.-clamp(a.x/max(uRmax,1.),0.,1.);vAlpha=.28+.72*near*near;
  float s=clamp(b.z*uZ,.95,3.2)*(.75+.5*near);vPx=s*uDpr;
  vec2 screen=(p-uCamera)*uZ*uDpr*2./uView;
  gl_Position=vec4(vec2(screen.x,-screen.y)+corner*s*4.*uDpr*2./uView,0,1);
}`;

const FRAGMENT = `#version 300 es
precision highp float;flat in float vPx,vAlpha;in vec2 vU;out vec4 color;uniform vec3 uRaw,uLive;
void main(){
  float d=length(vU)*4.,aa=1.2/max(vPx,1.);
  float core=1.-smoothstep(1.-aa,1.+aa*.4,d);
  vec3 c=mix(uRaw,uLive,vAlpha*vAlpha*.6);float alpha=core*vAlpha;
  color=vec4(c*alpha,alpha);
}`;

function rgb(value: string): [number, number, number] {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(value);
  return hex ? [parseInt(hex[1]!, 16) / 255, parseInt(hex[2]!, 16) / 255, parseInt(hex[3]!, 16) / 255] : [0, 0, 0];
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

  const program = context.createProgram()!;
  for (const [type, source] of [[context.VERTEX_SHADER, VERTEX], [context.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = context.createShader(type)!;
    context.shaderSource(shader, source);
    context.compileShader(shader);
    context.attachShader(program, shader);
    context.deleteShader(shader);
  }
  context.linkProgram(program);
  if (!context.getProgramParameter(program, context.LINK_STATUS)) {
    context.deleteProgram(program);
    return null;
  }
  const uniform = (name: string) => context.getUniformLocation(program, name);
  const uniforms = {
    nodes: uniform("uNodes"), offsets: uniform("uOffsets"), phase: uniform("uPhase"), zoom: uniform("uZ"),
    dpr: uniform("uDpr"), rmax: uniform("uRmax"), camera: uniform("uCamera"), view: uniform("uView"),
    raw: uniform("uRaw"), live: uniform("uLive"),
  };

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
  context.enable(context.BLEND);
  context.blendFunc(context.ONE, context.ONE_MINUS_SRC_ALPHA);

  const lost = (event: Event) => {
    event.preventDefault();
    onLost();
  };
  canvas.addEventListener("webglcontextlost", lost);

  const ground = rgb(colors.ground);
  return {
    resize(width, height, dpr) {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    },
    draw(frame) {
      context.viewport(0, 0, canvas.width, canvas.height);
      context.clearColor(ground[0], ground[1], ground[2], 1);
      context.clear(context.COLOR_BUFFER_BIT);
      context.useProgram(program);
      context.uniform1i(uniforms.nodes, 0);
      context.uniform1i(uniforms.offsets, 1);
      context.uniform1f(uniforms.phase, frame.phase);
      context.uniform1f(uniforms.zoom, frame.camera.z);
      context.uniform1f(uniforms.dpr, frame.dpr);
      context.uniform1f(uniforms.rmax, scene.rmax);
      context.uniform2f(uniforms.camera, frame.camera.x, frame.camera.y);
      context.uniform2f(uniforms.view, canvas.width, canvas.height);
      context.uniform3fv(uniforms.raw, rgb(colors.raw));
      context.uniform3fv(uniforms.live, rgb(colors.live));
      context.bindVertexArray(vertices);
      context.drawArraysInstanced(context.TRIANGLE_STRIP, 0, 4, scene.count);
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
    destroy() {
      canvas.removeEventListener("webglcontextlost", lost);
      context.deleteTexture(nodeTexture);
      context.deleteTexture(offsetTexture);
      context.deleteVertexArray(vertices);
      context.deleteProgram(program);
      context.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.width = 0;
      canvas.height = 0;
    },
  };
};
