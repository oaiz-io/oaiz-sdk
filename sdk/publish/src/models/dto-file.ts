export interface DtoFile {
  accessedAt?: string;
  contentType: string;
  createdAt: string;
  filename: string;
  id: string;
  organisationUuid: string;
  sha256: string;
  size: number;
  uploadedBy?: string;
  uploadedByAppUuid?: string;
}
