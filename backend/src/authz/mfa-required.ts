/**
 * El MFA es opcional, salvo para quien puede hacer daño a otros si le roban la contraseña:
 * el equipo de la plataforma y quien administra una empresa, sus campañas o ve sus resultados.
 */
export const mfaRequired = (role: string, orgRole?: string | null): boolean => role !== 'USER' || (!!orgRole && orgRole !== 'EMPLOYEE');
