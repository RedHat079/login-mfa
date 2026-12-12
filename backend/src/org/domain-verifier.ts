import { Injectable } from '@nestjs/common';
import { Resolver } from 'node:dns/promises';
import { VERIFY_HOST_PREFIX, VERIFY_VALUE_PREFIX } from './domains.js';

/**
 * Comprueba que quien pide verificar un dominio controla su DNS: debe existir un registro TXT
 * `_loginmfa-verify.<dominio>` con el código. Es una clase aparte para poder sustituirla en los tests.
 */
@Injectable()
export class DomainVerifier {
  async isVerified(domain: string, token: string): Promise<boolean> {
    try {
      const resolver = new Resolver({ timeout: 3000, tries: 1 });
      const records = await resolver.resolveTxt(`${VERIFY_HOST_PREFIX}.${domain}`);
      // Un TXT largo viene partido en trozos: se unen antes de comparar.
      return records.some((chunks) => chunks.join('') === `${VERIFY_VALUE_PREFIX}${token}`);
    } catch {
      return false; // no existe, sin red o tiempo agotado: no verificado
    }
  }
}
