export interface DepartmentDefinition {
  code: string;
  name: string;
}

/** Initial department workspaces. `code` is also the allow-listed storage folder name. */
export const DEFAULT_DEPARTMENTS: readonly DepartmentDefinition[] = [
  { code: 'HR', name: 'Human Resources' },
  { code: 'FIN', name: 'Finance' },
  { code: 'ADM', name: 'Administration' },
  { code: 'IT', name: 'Information Technology' },
  { code: 'OPS', name: 'Operations' },
  { code: 'PRC', name: 'Procurement' },
  { code: 'MGT', name: 'Management' },
  { code: 'SAF', name: 'Safety' },
];

export const DEPARTMENT_CODE_PATTERN = /^[A-Z0-9_]{2,16}$/;
