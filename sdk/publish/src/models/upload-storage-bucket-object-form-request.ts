export interface UploadStorageBucketObjectFormRequest {
  file: Blob | ArrayBuffer | Uint8Array;
  path: string;
}
