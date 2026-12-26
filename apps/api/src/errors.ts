/** An error whose message is safe and useful to show to the person at the counter. */
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}
export const badRequest = (message: string, code = "invalid") => new AppError(400, code, message);
export const notFound = (what: string) => new AppError(404, "not_found", `${what} was not found`);
export const conflict = (message: string, code = "conflict") => new AppError(409, code, message);
export const forbidden = (message: string, code = "forbidden") => new AppError(403, code, message);
