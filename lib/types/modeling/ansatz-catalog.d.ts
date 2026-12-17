declare const LIMITS: {
    cad: number;
    metadata: number;
    tracking: number;
    preview: number;
    step: number;
    validation: number;
};
type FileKind = keyof typeof LIMITS;
type DownloadKind = 'cad' | 'tracking' | 'metadata' | 'preview';
interface CatalogFile {
    path: string;
    bytes: number;
    sha256: string;
}
export interface AnsatzDrive {
    joint_id: number;
    coordinate: 'rotation' | 'slide';
    min: number;
    max: number;
    cli: string;
    named: boolean;
    unit: 'mm' | 'rad';
}
export interface AnsatzDemo {
    id: string;
    title: string;
    description: string;
    group: string;
    parts: number;
    constraints: number;
    kinds: string[];
    dof: number;
    drives: AnsatzDrive[];
    frames: number;
    triangles: number;
    files: Record<FileKind, CatalogFile>;
}
export interface AnsatzCatalog {
    schemaVersion: 1;
    solver: 'ansatz-wasm@0.5.0';
    baseUrl: string;
    units: 'mm';
    upAxis: 'Z';
    angle: 'rad';
    groups: Record<string, string>;
    items: AnsatzDemo[];
}
export declare function getAnsatzCatalog(workspaceRoot: string, preferCache?: boolean): Promise<AnsatzCatalog>;
export declare function getAnsatzDemo(workspaceRoot: string, id: string, preferCache?: boolean): Promise<AnsatzDemo>;
export declare function getAnsatzFile(workspaceRoot: string, demo: AnsatzDemo, kind: DownloadKind): Promise<Buffer>;
export {};
