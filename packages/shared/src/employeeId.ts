/**
 * Employee IDs are the sign-in name (e.g. EMP0042, FIN-017). Letters, digits, dot, dash and
 * underscore; stored and compared in upper case.
 */
export const EMPLOYEE_ID_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,31}$/;
export const EMPLOYEE_ID_MAX = 32;

export const normalizeEmployeeId = (value: string): string => value.trim().toUpperCase();

export const isValidEmployeeId = (value: string): boolean =>
  EMPLOYEE_ID_PATTERN.test(normalizeEmployeeId(value));
