// Composition de l'image de la camera virtuelle : camera + effacement de la silhouette + skin,
// fondus dans UNE image, a partir de la meme trame que celle qui a servi au suivi. Le skin ne
// peut donc plus etre en retard sur la personne, et la personne peut etre remplacee par le decor
// vide (photo prise une fois) avant que le skin soit dessine.
// Deux passes du meme programme : l'apercu (canvas visible) et la sortie (tampon hors ecran,
// relue sans bloquer le fil principal).

const VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUv;
uniform float uFlipY;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos.x, aPos.y * uFlipY, 0.0, 1.0);
}`;

// uMask : une ligne = un texel du haut vers le bas (d'ou le 1 - y). La dilatation (maximum sur un
// voisinage) fait deborder le masque de la silhouette : mieux vaut effacer un peu de decor en trop
// (remplace par le meme decor) que laisser un contour de la personne.
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uVideo;
uniform sampler2D uPlate;
uniform sampler2D uMask;
uniform sampler2D uSkin;
uniform float uErase;
uniform float uHasSkin;
uniform float uSwap;
uniform vec2 uMaskStep;

float person(vec2 uv) {
  vec2 at = vec2(uv.x, 1.0 - uv.y);
  float value = 0.0;
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      value = max(value, texture(uMask, at + vec2(float(x), float(y)) * uMaskStep).r);
    }
  }
  return smoothstep(0.08, 0.3, value);
}

void main() {
  vec3 color = texture(uVideo, vUv).rgb;
  // 2 : decor fige (la photo remplace toute l'image) ; 1 : silhouette decoupee dans l'image en direct.
  if (uErase > 1.5) color = texture(uPlate, vUv).rgb;
  else if (uErase > 0.5) color = mix(color, texture(uPlate, vUv).rgb, person(vUv));
  vec4 skin = texture(uSkin, vUv) * uHasSkin;
  color = skin.rgb + color * (1.0 - skin.a);
  outColor = vec4(uSwap > 0.5 ? color.bgr : color, 1.0);
}`;

// Pas de la dilatation du masque, en texels du masque (256 de large : 1 texel ~ 0,4 % de l'image).
const MASK_GROW = 1.5;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader : ${gl.getShaderInfoLog(shader)}`);
  return shader;
}

function createProgram(gl) {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Programme : ${gl.getProgramInfoLog(program)}`);
  return program;
}

function createTexture(gl) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

/**
 * @param {{ canvas: HTMLCanvasElement }} options canvas de l'apercu (contexte WebGL2 cree ici)
 */
export function createCompositor({ canvas }) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: false, desynchronized: true });
  if (!gl) throw new Error('WebGL2 indisponible');
  const program = createProgram(gl);
  gl.useProgram(program);
  const uniform = (name) => gl.getUniformLocation(program, name);
  const u = {
    flipY: uniform('uFlipY'), erase: uniform('uErase'), hasSkin: uniform('uHasSkin'), swap: uniform('uSwap'), maskStep: uniform('uMaskStep')
  };
  ['uVideo', 'uPlate', 'uMask', 'uSkin'].forEach((name, unit) => gl.uniform1i(uniform(name), unit));

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const textures = { video: createTexture(gl), plate: createTexture(gl), mask: createTexture(gl), skin: createTexture(gl) };
  const bind = (unit, texture) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  };
  // Image (video, photo, canvas) : premiere ligne en bas de la texture, comme le repere de l'ecran.
  const upload = (unit, texture, source, premultiplied = false) => {
    bind(unit, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiplied);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  };

  let hasPlate = false;
  let width = 0;
  let height = 0;
  // Sortie : tampon a la taille de l'image, relu aussitot dessine. Une relecture differee (tampon de
  // pixels + barriere) a ete essayee : son etat n'est connu qu'apres un retour a la boucle
  // d'evenements, et une image sur deux partait en retard ou pas du tout.
  const target = gl.createFramebuffer();
  const targetTexture = createTexture(gl);
  let pixels = new Uint8Array(0);
  let ready = false;

  function resize(w, h) {
    if (w === width && h === height) return;
    width = w;
    height = h;
    canvas.width = w;
    canvas.height = h;
    ready = false;
    bind(4, targetTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, targetTexture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    pixels = new Uint8Array(w * h * 4);
  }

  function draw(flipY, swap) {
    gl.uniform1f(u.flipY, flipY);
    gl.uniform1f(u.swap, swap);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  return {
    canvas,
    get hasPlate() {
      return hasPlate;
    },
    /** Decor vide (photo sans personne) qui remplace la silhouette ; `null` l'oublie. */
    setPlate(image) {
      hasPlate = Boolean(image);
      if (image) upload(1, textures.plate, image);
    },
    /**
     * Compose une image. `frame` : image de la camera ; `mask` : silhouette (ou null) ; `fullPlate` :
     * le decor remplace toute l'image ; `skin` : canvas du rendu 3D en alpha premultiplie (ou null).
     * `preview` dessine aussi le canvas visible, `output` relit l'image pour la camera virtuelle.
     */
    render({ frame, width: w, height: h, mask, fullPlate, skin, preview, output }) {
      resize(w, h);
      upload(0, textures.video, frame);
      const frozen = Boolean(fullPlate) && hasPlate;
      const erase = !frozen && Boolean(mask) && hasPlate;
      if (erase) {
        bind(2, textures.mask);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mask.width, mask.height, 0, gl.RED, gl.UNSIGNED_BYTE, mask.data);
        gl.uniform2f(u.maskStep, MASK_GROW / mask.width, MASK_GROW / mask.height);
      }
      if (skin) upload(3, textures.skin, skin, true);
      gl.uniform1f(u.erase, frozen ? 2 : Number(erase));
      gl.uniform1f(u.hasSkin, skin ? 1 : 0);
      if (preview) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        draw(1, 0);
      }
      if (!output) return;
      // Sortie retournee (premiere ligne lue = haut de l'image) et en B, G, R : l'ordre attendu
      // par la camera virtuelle, sans conversion cote JavaScript.
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      draw(-1, 1);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      ready = true;
    },
    /**
     * Image de sortie de la derniere composition, une seule fois, ou null. Pixels sur 4 octets
     * (B, G, R, inutilise), lignes de haut en bas ; le tableau est reutilise d'une image a l'autre.
     * @returns {{ pixels: Uint8Array, width: number, height: number } | null}
     */
    read() {
      if (!ready) return null;
      ready = false;
      return { pixels, width, height };
    }
  };
}
