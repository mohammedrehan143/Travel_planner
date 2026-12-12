import { Request, Response, NextFunction } from 'express';

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const statusCode = err.statusCode || (res.statusCode !== 200 ? res.statusCode : 500);
  const isProduction = process.env.NODE_ENV === 'production';

  console.error(`[Error] ${req.method} ${req.url} - ${err.message}`, err.stack);

  res.status(statusCode).json({
    error: isProduction && statusCode >= 500 ? 'Internal Server Error' : (err.name || 'Internal Server Error'),
    message:
      isProduction && statusCode >= 500
        ? 'An unexpected error occurred while processing your request.'
        : (err.message || 'An unexpected error occurred while processing your request.'),
    ...(isProduction ? {} : { stack: err.stack })
  });
}
