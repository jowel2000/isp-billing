export interface AuthUser {
  id: string;
  tenantId: string;
  name: string;
  mobile: string;
  email: string | null;
  photoPath?: string | null;
  role: string;
  roleLevel: number;
  permissions: string[];
  areaIds: string[];
  /** Set for client-role tokens so the portal targets the right client. */
  clientId?: string | null;
}
