export const VERCEL_REQUEST_BYTES = 4 * 1024 * 1024;

export function isVercelRuntime(source: NodeJS.ProcessEnv = process.env): boolean {
  return source.VERCEL === "1";
}

export function vercelUploadBytes(configuredBytes: number, source: NodeJS.ProcessEnv = process.env): number {
  if (!isVercelRuntime(source)) return configuredBytes;
  return Math.min(configuredBytes, VERCEL_REQUEST_BYTES);
}
