import { Request, Response, NextFunction } from 'express';
import { AuditLog } from '../models';

export function audit(action: string, resource?: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.statusCode < 400) {
        void AuditLog.create({
          adminUserId: req.admin?.sub,
          action,
          resource,
          resourceId:
            typeof body === 'object' && body && 'id' in body
              ? String((body as { id: unknown }).id)
              : req.params.id,
          details: {
            method: req.method,
            path: req.path,
            bodyKeys: req.body && typeof req.body === 'object' ? Object.keys(req.body) : [],
          },
          ipAddress: req.ip,
          userAgent: req.get('user-agent') || undefined,
        }).catch(() => undefined);
      }
      return originalJson(body);
    }) as Response['json'];
    next();
  };
}
