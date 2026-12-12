import { emailDomain, isPublicProvider, normalizeDomain, verifyRecord } from './domains.js';

describe('dominios de una organización', () => {
  it.each([
    ['miempresa.com', 'miempresa.com'],
    ['  MiEmpresa.COM  ', 'miempresa.com'],
    ['miempresa.com.', 'miempresa.com'],
    ['mail.mi-empresa.co.uk', 'mail.mi-empresa.co.uk'],
    ['a1.io', 'a1.io'],
  ])('acepta y normaliza %j', (input, expected) => {
    expect(normalizeDomain(input)).toBe(expected);
  });

  it.each([
    ['sin punto', 'localhost'],
    ['vacío', ''],
    ['un solo carácter por etiqueta corta', 'a.b'],
    ['con espacio', 'mi empresa.com'],
    ['con esquema', 'https://miempresa.com'],
    ['con ruta', 'miempresa.com/x'],
    ['con puerto', 'miempresa.com:8080'],
    ['con arroba', 'ana@miempresa.com'],
    ['etiqueta vacía', 'mi..empresa.com'],
    ['empieza con guion', '-miempresa.com'],
    ['termina con guion', 'miempresa-.com'],
    ['TLD numérico (una IP)', '192.168.0.1'],
    ['no ASCII', 'miempresá.com'],
    ['salto de línea', 'miempresa.com\nx.com'],
    ['etiqueta de más de 63', `${'a'.repeat(64)}.com`],
    ['más de 253 caracteres', `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.${'e'.repeat(20)}.com`],
  ])('rechaza: %s', (_name, input) => {
    expect(normalizeDomain(input)).toBeNull();
  });

  it('los proveedores de correo públicos no valen como dominio de empresa', () => {
    for (const d of ['gmail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'proton.me', 'icloud.com']) expect(isPublicProvider(d)).toBe(true);
    expect(isPublicProvider('miempresa.com')).toBe(false);
  });

  it('saca el dominio de un correo', () => {
    expect(emailDomain('ana@miempresa.com')).toBe('miempresa.com');
    expect(emailDomain('ana@sub.miempresa.com')).toBe('sub.miempresa.com');
    expect(emailDomain('a@b@miempresa.com')).toBe('miempresa.com'); // se toma la última arroba
    expect(emailDomain('sin-arroba')).toBeNull();
    expect(emailDomain('@miempresa.com')).toBeNull();
    expect(emailDomain('ana@')).toBeNull();
  });

  it('el registro DNS que se pide es el esperado', () => {
    expect(verifyRecord('miempresa.com', 'abc123')).toEqual({ host: '_loginmfa-verify.miempresa.com', type: 'TXT', value: 'loginmfa-verify=abc123' });
  });
});
