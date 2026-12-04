export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string = "error",
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
