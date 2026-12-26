/**
 * Picture filters as a WebGL2 shader. When any dial is off-neutral a canvas the size of the video's
 * own frame is laid over the <video> element and repainted for every presented frame; because it is
 * a replaced element with the same intrinsic size, fit/fill/stretch and zoom apply to it unchanged.
 * With everything neutral the canvas is removed from view and nothing runs.
 */
import { isNeutralPicture, type Picture } from '@shared/tuning';

const VERTEX = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  v_uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_time;
uniform float u_brightness, u_contrast, u_saturation, u_gamma, u_hue, u_temperature;
uniform float u_sharpness, u_deband, u_vignette, u_grain;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 tex(vec2 offset) { return texture(u_tex, v_uv + offset * u_texel).rgb; }

void main() {
  vec3 c = tex(vec2(0.0));

  // Deband: in flat areas, average a few distant neighbours so colour steps dissolve.
  if (u_deband > 0.0) {
    float a = hash(v_uv + fract(u_time)) * 6.2831853;
    float r = 8.0 + 16.0 * hash(v_uv.yx + 0.37);
    vec2 d = vec2(cos(a), sin(a)) * r;
    vec3 n1 = tex(d), n2 = tex(-d), n3 = tex(vec2(-d.y, d.x)), n4 = tex(vec2(d.y, -d.x));
    vec3 diff = max(max(abs(n1 - c), abs(n2 - c)), max(abs(n3 - c), abs(n4 - c)));
    float flatness = 1.0 - step(0.008 + 0.025 * u_deband, max(diff.r, max(diff.g, diff.b)));
    c = mix(c, (n1 + n2 + n3 + n4) * 0.25, flatness);
  }

  // Contrast-adaptive sharpening: strong on soft detail, gentle where edges are already crisp.
  if (u_sharpness > 0.0) {
    vec3 n = tex(vec2(0.0, -1.0)), s = tex(vec2(0.0, 1.0)), w = tex(vec2(-1.0, 0.0)), e = tex(vec2(1.0, 0.0));
    vec3 lo = min(c, min(min(n, s), min(w, e)));
    vec3 hi = max(c, max(max(n, s), max(w, e)));
    vec3 amp = sqrt(clamp(min(lo, 1.0 - hi) / max(hi, 1e-4), 0.0, 1.0));
    vec3 k = -amp / mix(8.0, 4.5, u_sharpness);
    c = mix(c, clamp((c + (n + s + w + e) * k) / (1.0 + 4.0 * k), 0.0, 1.0), min(1.0, u_sharpness * 2.0));
  }

  c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / u_gamma));
  c = (c - 0.5) * u_contrast + 0.5 + u_brightness;

  // Hue rotation in YIQ keeps brightness where it is.
  if (u_hue != 0.0) {
    float y = dot(c, vec3(0.299, 0.587, 0.114));
    float i = dot(c, vec3(0.596, -0.274, -0.322));
    float q = dot(c, vec3(0.211, -0.523, 0.312));
    float h = radians(u_hue);
    float i2 = i * cos(h) - q * sin(h);
    float q2 = i * sin(h) + q * cos(h);
    c = vec3(y + 0.956 * i2 + 0.621 * q2, y - 0.272 * i2 - 0.647 * q2, y - 1.106 * i2 + 1.703 * q2);
  }

  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(luma), c, u_saturation);
  c *= vec3(1.0 + 0.14 * u_temperature, 1.0 + 0.02 * u_temperature, 1.0 - 0.18 * u_temperature);

  if (u_vignette > 0.0) c *= 1.0 - u_vignette * smoothstep(0.25, 0.8, distance(v_uv, vec2(0.5)));
  if (u_grain > 0.0) c += (hash(v_uv * 913.0 + fract(u_time)) - 0.5) * 0.14 * u_grain;

  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

const UNIFORMS = ['brightness', 'contrast', 'saturation', 'gamma', 'hue', 'temperature', 'sharpness', 'deband', 'vignette', 'grain'] as const;

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback: (cb: () => void) => number;
  cancelVideoFrameCallback: (handle: number) => void;
};

export class VideoShader {
  readonly canvas = document.createElement('canvas');
  private gl: WebGL2RenderingContext | null = null;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private picture: Picture | null = null;
  private frame = 0;
  private failed = false;
  /** Called once if this machine can't run the shader. */
  onUnavailable: () => void = () => {};

  constructor(private video: HTMLVideoElement) {
    this.canvas.className = 'player__fx';
    this.canvas.hidden = true;
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.gl = null; this.canvas.hidden = true; });
    this.canvas.addEventListener('webglcontextrestored', () => this.draw());
    // Stopped, seeked and newly loaded frames are not always reported by the frame callback.
    for (const ev of ['loadeddata', 'seeked', 'pause']) video.addEventListener(ev, () => this.draw());
    // A new source may drop the pending frame callback, so ask again.
    video.addEventListener('loadeddata', () => { if (this.picture) this.arm(); });
    video.addEventListener('emptied', () => { this.canvas.hidden = true; });
  }

  get active(): boolean { return this.picture != null && !this.failed; }

  set(picture: Picture): void {
    const on = !isNeutralPicture(picture);
    this.picture = on ? picture : null;
    if (!on) {
      this.disarm();
      this.canvas.hidden = true;
      return;
    }
    this.arm();
    this.draw();
  }

  private disarm(): void {
    if (this.frame) (this.video as FrameVideo).cancelVideoFrameCallback(this.frame);
    this.frame = 0;
  }

  /** Repaint on every presented frame for as long as filters are on. */
  private arm(): void {
    this.disarm();
    this.frame = (this.video as FrameVideo).requestVideoFrameCallback(() => {
      this.frame = 0;
      this.draw();
      if (this.picture) this.arm();
    });
  }

  private setup(): WebGL2RenderingContext | null {
    if (this.gl) return this.gl;
    if (this.failed) return null;
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });
    try {
      if (!gl) throw new Error('WebGL2 is not available');
      const program = gl.createProgram()!;
      for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? 'Shader failed to link');
      gl.useProgram(program);
      for (const name of [...UNIFORMS, 'texel', 'time']) this.uniforms.set(name, gl.getUniformLocation(program, `u_${name}`));
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
      for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
      this.gl = gl;
      return gl;
    } catch (err) {
      console.warn('Video filters unavailable', err);
      this.fail();
      return null;
    }
  }

  private fail(): void {
    this.failed = true;
    this.canvas.hidden = true;
    this.onUnavailable();
  }

  /** Paint the current video frame through the filters. */
  draw(): void {
    const v = this.video;
    const p = this.picture;
    if (!p || v.readyState < 2 || !v.videoWidth) return;
    const gl = this.setup();
    if (!gl || gl.isContextLost()) return;
    if (this.canvas.width !== v.videoWidth || this.canvas.height !== v.videoHeight) {
      this.canvas.width = v.videoWidth;
      this.canvas.height = v.videoHeight;
    }
    try {
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v);
    } catch (err) {
      console.warn('Video filters could not read the frame', err);
      this.fail();
      return;
    }
    for (const name of UNIFORMS) gl.uniform1f(this.uniforms.get(name)!, p[name]);
    gl.uniform2f(this.uniforms.get('texel')!, 1 / v.videoWidth, 1 / v.videoHeight);
    gl.uniform1f(this.uniforms.get('time')!, v.currentTime % 100);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.canvas.hidden = false;
  }
}
