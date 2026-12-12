export type ApiFieldError = {
  path: string;
  message: string;
};

export class HttpError extends Error {
  readonly statusCode: number;
  readonly errors: ApiFieldError[];
  readonly providerStatus: number | null;
  readonly providerCode: string | null;

  constructor(
    statusCode: number,
    message: string,
    errors: ApiFieldError[] = [],
    provider?: { status: number | null; code: string | null },
  ) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.errors = errors;
    this.providerStatus = provider?.status ?? null;
    this.providerCode = provider?.code ?? null;
  }
}
