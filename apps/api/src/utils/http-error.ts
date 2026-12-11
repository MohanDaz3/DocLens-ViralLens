export type ApiFieldError = {
  path: string;
  message: string;
};

export class HttpError extends Error {
  readonly statusCode: number;
  readonly errors: ApiFieldError[];

  constructor(
    statusCode: number,
    message: string,
    errors: ApiFieldError[] = [],
  ) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.errors = errors;
  }
}
