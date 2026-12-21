/** خطأ موجّه للمستخدم برسالة بالعربية والإنجليزية */
export class DomainError extends Error {
  constructor(public ar: string, public en: string, public code = 'DOMAIN') {
    super(en);
  }
}
export class ForbiddenError extends DomainError {
  constructor() {
    super('لا تملك صلاحية لهذا الإجراء.', 'You do not have permission for this action.', 'FORBIDDEN');
  }
}
export class NotFoundError extends DomainError {
  constructor() {
    super('العنصر غير موجود أو لا تملك صلاحية الوصول إليه.', 'Not found, or you do not have access.', 'NOT_FOUND');
  }
}
