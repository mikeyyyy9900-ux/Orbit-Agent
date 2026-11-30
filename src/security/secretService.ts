import type * as vscode from 'vscode';
import type { ProviderProfile } from '../shared/protocol';

export interface CustomHeader {
  name: string;
  value: string;
}

/**
 * The only component allowed to read provider credentials. Values never leave
 * the extension host except as an Authorization header on the request to the
 * provider that owns them.
 */
export class SecretService {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  async getApiKey(provider: ProviderProfile): Promise<string | undefined> {
    const value = await this.secrets.get(provider.secretRef);
    return value?.trim() || undefined;
  }

  async setApiKey(provider: ProviderProfile, key: string): Promise<void> {
    const trimmed = key.trim();
    if (!trimmed) {
      await this.secrets.delete(provider.secretRef);
      return;
    }
    await this.secrets.store(provider.secretRef, trimmed);
  }

  async deleteApiKey(provider: ProviderProfile): Promise<void> {
    await this.secrets.delete(provider.secretRef);
    await this.secrets.delete(this.headersRef(provider));
  }

  async hasApiKey(provider: ProviderProfile): Promise<boolean> {
    return Boolean(await this.getApiKey(provider));
  }

  async getHeaders(provider: ProviderProfile): Promise<Record<string, string>> {
    const raw = await this.secrets.get(this.headersRef(provider));
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as CustomHeader[];
      return Object.fromEntries(
        parsed
          .filter((header) => header && typeof header.name === 'string' && typeof header.value === 'string')
          .map((header) => [header.name.trim(), header.value]),
      );
    } catch {
      return {};
    }
  }

  async setHeaders(provider: ProviderProfile, headers: CustomHeader[]): Promise<void> {
    const cleaned = headers
      .map((header) => ({ name: header.name.trim(), value: header.value }))
      .filter((header) => header.name && header.value);
    if (cleaned.length === 0) {
      await this.secrets.delete(this.headersRef(provider));
      return;
    }
    await this.secrets.store(this.headersRef(provider), JSON.stringify(cleaned));
  }

  async hasHeaders(provider: ProviderProfile): Promise<boolean> {
    return Object.keys(await this.getHeaders(provider)).length > 0;
  }

  async deleteProviderSecrets(provider: ProviderProfile): Promise<void> {
    await this.secrets.delete(provider.secretRef);
    await this.secrets.delete(this.headersRef(provider));
  }

  private headersRef(provider: ProviderProfile): string {
    return provider.secretRef.replace(/\.apiKey$/, '.headers');
  }
}
