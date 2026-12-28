in vec2 ndc;
out vec4 fragment;
#define gl_FragColor fragment

uniform mat4 projectionInverse, cameraWorld, worldToClip;
uniform sampler2D nodes, triangles, values;
uniform int nodeCount, field;
uniform vec2 gaugeCenter, gaugePhase, normalizerCenter, normalizerPhase, range;
uniform vec3 placementCenter;
uniform mat3 inverseRotation;
uniform vec3 areaColors[3], movementColors[5], wallColor, contextColor;

vec4 get(sampler2D table, int i) {
  return texelFetch(table, ivec2(i % 1024, i / 1024), 0);
}

float cross2(vec2 a, vec2 b) { return a.x*b.y - a.y*b.x; }

vec2 undoGauge(vec2 z, vec2 a, vec2 cs) {
  vec2 w = vec2(cs.x*z.x + cs.y*z.y, cs.x*z.y - cs.y*z.x);
  vec2 denominator = vec2(1.0 + dot(a,w), cross2(a,w));
  vec2 numerator = w + a;
  return vec2(dot(numerator, denominator), cross2(denominator, numerator)) / dot(denominator, denominator);
}

int locate(vec2 uv, out vec3 beta) {
  int node = 0, face = -1;
  while (node < nodeCount) {
    vec4 bounds = get(nodes, 2*node);
    vec3 entry = get(nodes, 2*node+1).xyz;
    if (any(lessThan(uv, bounds.xy)) || any(greaterThan(uv, bounds.zw))) {
      node = int(entry.x);
      continue;
    }
    for (int j = 0; j < int(entry.z); j++) {
      int i = 2*(int(entry.y)+j);
      vec4 ab = get(triangles, i), c = get(triangles, i+1);
      vec2 e = ab.zw - ab.xy, f = c.xy - ab.xy, delta = uv - ab.xy;
      float det = cross2(e,f);
      float b1 = cross2(delta,f)/det, b2 = cross2(e,delta)/det;
      vec3 b = vec3(1.0-b1-b2, b1, b2);
      if (min(b.x, min(b.y,b.z)) >= -0.000002 && (face < 0 || int(c.z) < face)) {
        face = int(c.z);
        beta = max(b, 0.0);
        beta /= beta.x + beta.y + beta.z;
      }
    }
    node++;
  }
  return face;
}

void main() {
  vec4 viewPoint = projectionInverse * vec4(ndc, 0.0, 1.0);
  vec3 ray = normalize(mat3(cameraWorld) * viewPoint.xyz);
  float along = dot(-cameraPosition, ray);
  vec3 nearest = cameraPosition + along*ray;
  float square = 1.0 - dot(nearest,nearest);
  if (square < 0.0) discard;
  float distance = along - sqrt(square);
  if (distance <= 0.0) discard;
  vec3 q = normalize(cameraPosition + distance*ray);
  vec4 clip = worldToClip * vec4(q, 1.0);
  float depth = 0.5 + 0.5*clip.z/clip.w;
  if (depth < 0.0 || depth > 1.0) discard;
  gl_FragDepth = depth;

  int face = -1;
  vec3 beta = vec3(0.0);
  vec3 delta = inverseRotation * q + placementCenter;
  vec3 round = ((1.0-dot(placementCenter,placementCenter))/dot(delta,delta))*delta + placementCenter;
  if (round.z >= -0.000002) {
    vec2 uv = round.xy / (1.0+round.z);
    uv = undoGauge(undoGauge(uv, normalizerCenter, normalizerPhase), gaugeCenter, gaugePhase);
    face = locate(uv, beta);
  }
  vec3 light = normalize(vec3(-.48, .65, 1.0));
  vec3 normalInView = transpose(mat3(cameraWorld))*q;
  float shade = .52 + .48*max(dot(normalInView, light), 0.0);
  vec3 color = face < 0 ? contextColor : wallColor;
  if (face >= 0 && field != 0) {
    vec3 sampleValue = get(values, face).xyz;
    float value = field == 1 ? dot(beta, sampleValue) : sampleValue.x;
    float t = clamp((value-range.x)/(range.y-range.x), 0.0, 1.0);
    if (field == 1) {
      int k = min(3,int(t*4.0));
      color = mix(movementColors[k], movementColors[k+1], t*4.0-float(k));
    } else {
      int k = min(1,int(t*2.0));
      color = mix(areaColors[k], areaColors[k+1], t*2.0-float(k));
    }
  }
  fragment = vec4(color*shade, 1.0);
  #include <colorspace_fragment>
}
