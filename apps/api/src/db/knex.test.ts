import { describe, expect, it } from 'vitest';
import { parseMysqlUrl } from './knex.js';

describe('parseMysqlUrl', () => {
  it('parses credentials, host, port and database', () => {
    expect(parseMysqlUrl('mysql://dmcs_app:p%40ss%3Aword@10.0.0.5:3307/dmcs')).toEqual({
      host: '10.0.0.5',
      port: 3307,
      user: 'dmcs_app',
      password: 'p@ss:word',
      database: 'dmcs',
    });
  });

  it('defaults the port and requires a database', () => {
    expect(parseMysqlUrl('mysql://u:p@localhost/db').port).toBe(3306);
    expect(() => parseMysqlUrl('mysql://u:p@localhost/')).toThrow(/database name/);
    expect(() => parseMysqlUrl('postgres://u:p@localhost/db')).toThrow(/mysql/);
  });
});
