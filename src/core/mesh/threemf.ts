/** 3MF (3D Manufacturing Format) writer: one object, millimetres, with a title and notes. */
import { zipSync, strToU8 } from 'fflate';
import type { TriMesh } from '../endcap/geometry.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface ThreeMFMeta { title: string; description?: string; application?: string }

export function to3MF(mesh: Pick<TriMesh, 'positions' | 'indices'>, meta: ThreeMFMeta): Uint8Array {
  const P = mesh.positions, I = mesh.indices;
  const verts: string[] = [];
  for (let i = 0; i < P.length; i += 3) verts.push(`<vertex x="${+P[i].toFixed(5)}" y="${+P[i + 1].toFixed(5)}" z="${+P[i + 2].toFixed(5)}"/>`);
  const tris: string[] = [];
  for (let t = 0; t < I.length; t += 3) tris.push(`<triangle v1="${I[t]}" v2="${I[t + 1]}" v3="${I[t + 2]}"/>`);
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <metadata name="Title">${esc(meta.title)}</metadata>
 <metadata name="Application">${esc(meta.application ?? '3D Toolset')}</metadata>
${meta.description ? ` <metadata name="Description">${esc(meta.description)}</metadata>\n` : ''} <resources>
  <object id="1" name="${esc(meta.title)}" type="model">
   <mesh>
    <vertices>${verts.join('')}</vertices>
    <triangles>${tris.join('')}</triangles>
   </mesh>
  </object>
 </resources>
 <build><item objectid="1"/></build>
</model>
`;
  const types = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>
`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
`;
  // fixed timestamp keeps the output byte-identical for the same input
  const mtime = new Date('2020-01-01T00:00:00Z');
  return zipSync({
    '[Content_Types].xml': [strToU8(types), { mtime }],
    '_rels/.rels': [strToU8(rels), { mtime }],
    '3D/3dmodel.model': [strToU8(model), { mtime }],
  }, { level: 6 });
}
