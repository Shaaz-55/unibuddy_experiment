import { api } from './api';
export const MAX_STORY_MEDIA_SIZE = 20 * 1024 * 1024;
export async function savePostedStory({ media, caption }) {
  const { id, url } = await api('authorize', { size: media.size });
  if (url) {
    const response = await fetch(url, {
      method: 'PUT',
      body: media,
      credentials: 'omit',
      redirect: 'error',
    });
    if (!response.ok) throw Error('Upload failed.');
  }
  await api('upload/' + id, url ? {} : media);
  return api('publish', { id, caption });
}
