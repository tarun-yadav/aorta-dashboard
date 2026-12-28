const FLOAT_PATTERN = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?";

/**
 * Parse ASCII or binary STL into indexed upload-display geometry.
 * Coordinates retain the source file's units and frame; bounds use those units.
 * @param {string} fileName Source filename retained in the display metadata.
 * @param {ArrayBuffer} arrayBuffer Complete STL bytes; the input is not mutated.
 * @returns {object} Uploaded-STL schema, flat vertex/face arrays, counts, and bounds.
 * @throws {Error} For empty, incomplete, non-finite, or repeated-vertex triangles.
 */
export function parseStlArrayBuffer(fileName, arrayBuffer) {
  if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < 15) {
    throw new Error("STL file is empty or too small.");
  }
  const mesh = looksLikeBinaryStl(arrayBuffer)
    ? parseBinaryStl(fileName, arrayBuffer)
    : parseAsciiStl(fileName, arrayBuffer);
  if (!mesh.faces.length) {
    throw new Error("STL file did not contain any triangles.");
  }
  return mesh;
}

function looksLikeBinaryStl(arrayBuffer) {
  if (arrayBuffer.byteLength < 84) {
    return false;
  }
  const view = new DataView(arrayBuffer);
  const triangleCount = view.getUint32(80, true);
  return 84 + triangleCount * 50 === arrayBuffer.byteLength;
}

function parseBinaryStl(fileName, arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const triangleCount = view.getUint32(80, true);
  const builder = meshBuilder(fileName);
  let offset = 84;
  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
    offset += 12;
    const face = [];
    for (let vertexIndex = 0; vertexIndex < 3; vertexIndex += 1) {
      face.push(builder.addVertex(
        view.getFloat32(offset, true),
        view.getFloat32(offset + 4, true),
        view.getFloat32(offset + 8, true)
      ));
      offset += 12;
    }
    builder.addFace(face);
    offset += 2;
  }
  return builder.finish("indexed_triangles_from_binary_stl_upload");
}

function parseAsciiStl(fileName, arrayBuffer) {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(arrayBuffer);
  const vertexPattern = new RegExp(`vertex\\s+(${FLOAT_PATTERN})\\s+(${FLOAT_PATTERN})\\s+(${FLOAT_PATTERN})`, "gi");
  const builder = meshBuilder(fileName);
  let match = vertexPattern.exec(text);
  let face = [];
  while (match) {
    face.push(builder.addVertex(Number(match[1]), Number(match[2]), Number(match[3])));
    if (face.length === 3) {
      builder.addFace(face);
      face = [];
    }
    match = vertexPattern.exec(text);
  }
  if (face.length) {
    throw new Error("ASCII STL ended with an incomplete triangle.");
  }
  return builder.finish("indexed_triangles_from_ascii_stl_upload");
}

function meshBuilder(fileName) {
  const vertices = [];
  const faces = [];
  const indexByVertex = new Map();
  const bounds = {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity]
  };

  return {
    addVertex(x, y, z) {
      if (![x, y, z].every(Number.isFinite)) {
        throw new Error("STL file contains a non-finite vertex coordinate.");
      }
      const key = `${x},${y},${z}`;
      const existing = indexByVertex.get(key);
      if (existing !== undefined) {
        return existing;
      }
      const index = vertices.length / 3;
      vertices.push(x, y, z);
      bounds.min[0] = Math.min(bounds.min[0], x);
      bounds.min[1] = Math.min(bounds.min[1], y);
      bounds.min[2] = Math.min(bounds.min[2], z);
      bounds.max[0] = Math.max(bounds.max[0], x);
      bounds.max[1] = Math.max(bounds.max[1], y);
      bounds.max[2] = Math.max(bounds.max[2], z);
      indexByVertex.set(key, index);
      return index;
    },
    addFace(face) {
      if (face.length !== 3 || new Set(face).size < 3) {
        throw new Error("STL file contains a degenerate triangle.");
      }
      faces.push(face[0], face[1], face[2]);
    },
    finish(topology) {
      return {
        schema_version: "aorta-dashboard.uploaded-stl-display.v1",
        mesh_display_format: "indexed_triangle_json",
        topology,
        source_filename: fileName,
        n_vertices_display: vertices.length / 3,
        n_faces_display: faces.length / 3,
        vertices,
        faces,
        bounds
      };
    }
  };
}
