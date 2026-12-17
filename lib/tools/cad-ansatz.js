/** ModelScope catalog commands. Only importing explicitly changes a session binding. */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { getAnsatzCatalog } from '../modeling/ansatz-catalog.js';
import { driveAnsatzAssembly, importAnsatzAssembly } from '../modeling/ansatz-assembly.js';
export function createAnsatzTools(deps, sessionKey) {
    const list = defineTool({
        name: 'cad_ansatz_list',
        description: 'Browse the ModelScope Ansatz Assembly catalog for example mechanism ids, descriptions and independent drives. Does not create a document.',
        parameters: {},
        output: {
            schema: {
                type: 'object', additionalProperties: false,
                properties: { items: { type: 'array', required: true, items: { type: 'json' }, description: 'ModelScope assemblies.' } },
            },
            render: (_, value) => [{ type: 'text', text: JSON.stringify(value.items) }],
        },
        isConcurrencySafe: () => true,
        async execute() {
            const { items } = await getAnsatzCatalog(deps.workspaceRoot);
            return { items: items.map(({ id, title, description, parts, dof, drives }) => ({ id, title, description, parts, dof, drives })) };
        },
    });
    const resultSchema = {
        type: 'object', additionalProperties: false,
        properties: {
            docId: { type: 'string', required: true, description: 'Workspace document id.' },
            name: { type: 'string', required: true, description: 'Workspace document name.' },
            id: { type: 'string', required: true, description: 'Catalog id.' },
            viewId: { type: 'string', required: true, description: 'Assembly view id.' },
            sceneUrl: { type: 'string', description: 'Versioned assembly scene URL.' },
            version: { type: 'number', required: true, description: 'Document version.' },
            instances: { type: 'number', required: true, description: 'Assembly instance count.' },
            triangles: { type: 'number', required: true, description: 'Assembly triangle count.' },
            drives: { type: 'array', required: true, items: { type: 'json' }, description: 'Ordered drives. Use their zero-based index with cad_ansatz_drive.' },
            applied: { type: 'number', description: 'Applied target in rad or mm.' },
        },
    };
    const output = {
        schema: resultSchema,
        render: (_, result) => {
            const r = result;
            const status = r.applied === undefined ? '已导入' : '已驱动至 ' + String(r.applied);
            return [{ type: 'text', text: status + ' · ' + String(r.name) + ' (' + String(r.docId) + ')\n' + JSON.stringify(r.drives) }];
        },
        presentationMeta: (_, result) => {
            const r = result;
            return {
                docId: String(r.docId), viewId: String(r.viewId), title: String(r.name), file: 'assembly',
                kind: '3d', doc: 'assembly', format: 'assembly', stats: { meshes: Number(r.instances), triangles: Number(r.triangles) },
                ...(r.sceneUrl ? { sceneUrl: String(r.sceneUrl) } : {}),
            };
        },
    };
    const resultOf = ({ meta, demo, triangles }) => {
        const viewId = 'asm-' + meta.id;
        const base = deps.ensureSceneRoute()?.replace('/scene', '/bin');
        return {
            id: demo.id, docId: meta.id, name: meta.name, version: meta.opCount, viewId,
            instances: demo.parts, triangles, drives: demo.drives,
            ...(base ? { sceneUrl: base + '/' + viewId + '?v=' + meta.opCount } : {}),
        };
    };
    const load = defineTool({
        name: 'cad_ansatz_import',
        description: 'Import a ModelScope Ansatz Assembly example by catalog id into a NEW workspace document and switch this session to it. Preserves parts, placements and solver constraints.',
        parameters: { id: { type: 'string', required: true, description: 'Example id from cad_ansatz_list, e.g. screw-clamp or cardan.' } },
        output,
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            const result = await importAnsatzAssembly(deps, args.id);
            await deps.registry.bind(sessionKey(exec), result.meta.id);
            return resultOf(result);
        },
    });
    const drive = defineTool({
        name: 'cad_ansatz_drive',
        description: 'Drive one independent channel of the active ModelScope example from its original pose and save the result. Other channels reset. Use 0 as target to restore the initial pose.',
        parameters: {
            drive: { type: 'number', required: true, description: 'Zero-based index into drives (not the joint id).' },
            target: { type: 'number', required: true, description: 'Target in the listed range, radians or mm.' },
        },
        output,
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            const docId = await deps.registry.bindingOf(sessionKey(exec));
            if (!docId)
                throw new Error('请先用 cad_ansatz_import 导入示例或用 cad_doc_open 打开已导入的示例');
            const result = await driveAnsatzAssembly(deps, docId, args.drive, args.target);
            return { ...resultOf(result), applied: result.applied };
        },
    });
    return [list, load, drive];
}
