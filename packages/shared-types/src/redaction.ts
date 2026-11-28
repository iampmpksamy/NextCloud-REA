const SENSITIVE_KEY_PATTERN =
  /^(password|apppassword|secret|token|authorization|cookie|set-cookie|apikey|api_key|credential|basicauth)$/i;

const BASIC_OR_BEARER_VALUE_PATTERN = /\b(Basic|Bearer)\s+[A-Za-z0-9+/=._-]+/gi;
const URL_CREDENTIALS_PATTERN = /(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;

export function redactString(input: string): string {
  return input
    .replace(BASIC_OR_BEARER_VALUE_PATTERN, '$1 [REDACTED]')
    .replace(URL_CREDENTIALS_PATTERN, '$1[REDACTED]:[REDACTED]@');
}

export function redactSensitiveData<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return redactString(value) as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1)) as T;
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key.replace(/[^a-zA-Z0-9_-]/g, ''))) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitiveData(entry, depth + 1);
      }
    }
    return out as T;
  }

  return value;
}
