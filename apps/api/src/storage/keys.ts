/** Object key scheme (database-design §7). Everything a user owns lives under `u/{userId}/`. */
export const storageKeys = {
  userPrefix: (userId: string) => `u/${userId}/`,
  documentPrefix: (userId: string, documentId: string) => `u/${userId}/d/${documentId}/`,
  original: (userId: string, documentId: string) => `u/${userId}/d/${documentId}/original`,
  rendition: (userId: string, documentId: string) => `u/${userId}/d/${documentId}/rendition.pdf`,
  layout: (userId: string, documentId: string) => `u/${userId}/d/${documentId}/layout.v1.json.gz`,
  thumbnail: (userId: string, documentId: string, size: 's' | 'm' | 'l') =>
    `u/${userId}/d/${documentId}/thumb-${size}.webp`,
};
