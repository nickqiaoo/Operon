const vertex = `#version 300 es
out vec2 uv;
void main() {
  uv = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  gl_Position = vec4(uv, 0., 1.);
}`

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 pixel;
uniform vec4 sound; // elapsed time, microphone, playback, spectral brightness
uniform vec3 mode;  // intro, thinking, muted

float hash(vec2 p) {
  vec3 v = fract(p.xyx * .1031);
  v += dot(v, v.yzx + 33.33);
  return fract((v.x + v.y) * v.z);
}

float noise2d(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3. - 2.*f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1)), f.x), f.y) - .5;
}

void main() {
  float t = sound.x;
  float energy = max(.75 * sound.y, sound.z);
  // Only the mist moves. The canvas clips the outer circle.
  vec2 drift = vec2(-.28, .16) * t;
  vec2 p = uv * 2.8 + drift;
  float cloud = noise2d(p) + .48 * noise2d(p * 2.2 - drift)
              + .23 * noise2d(p * 5.1) + .12 * noise2d(p * 11.);
  float slope = .44 + .16 * sin(t * .61);
  float crest = -.38 + slope * uv.x + .16 * uv.x * uv.x + .09 * sin(t + uv.x * 3.);
  crest += .26 * energy + .12 * mode.y + (.17 + .23 * sound.w) * cloud;
  float h = uv.y - crest;
  vec3 blue = mix(vec3(.19, .39, .90), vec3(.42, .59, .98),
                  smoothstep(0., 1.8, 1. - uv.y - .34 * uv.x + .26 * cloud));
  vec3 mist = mix(vec3(.66, .76, 1.), vec3(.97, .98, 1.), smoothstep(-.86, -.13, h));
  vec3 color = mix(mist, blue, smoothstep(-.24, .42, h));
  color = mix(color, vec3(.93, .96, 1.), .34 * mode.x);
  color = mix(color, vec3(.66, .71, .79) + .36 * (color - .6), .86 * mode.z);
  pixel = vec4(color, 1.);
}`

export function createOrbRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { depth: false, antialias: false, powerPreference: 'low-power' })
  if (!gl) return
  const program = gl.createProgram()
  if (!program) return
  for (const [kind, code] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind)
    if (!shader) {
      gl.deleteProgram(program)
      return
    }
    gl.shaderSource(shader, code)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return
  }
  gl.useProgram(program)
  const sound = gl.getUniformLocation(program, 'sound')
  const mode = gl.getUniformLocation(program, 'mode')
  return {
    draw(
      time: number,
      mic: number,
      playback: number,
      brightness: number,
      intro: number,
      thinking: number,
      muted: number,
    ) {
      gl.uniform4f(sound, time, mic, playback, brightness)
      gl.uniform3f(mode, intro, thinking, muted)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose() {
      gl.useProgram(null)
      gl.deleteProgram(program)
    },
  }
}
