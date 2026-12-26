let student = '';
export function identify(user) {
  student = user?.id || '';
}
export async function api(path, body) {
  const binary = body instanceof Blob;
  const response = await fetch(
    '/api/' + path,
    body === undefined
      ? { headers: { 'X-Student': student } }
      : {
          method: 'POST',
          headers: {
            'Content-Type': binary
              ? 'application/octet-stream'
              : 'application/json',
            'X-Student': student,
          },
          body: binary ? body : JSON.stringify(body),
        },
  );
  if (response.status === 401 && student && path !== 'verify')
    window.dispatchEvent(new Event('session-ended'));
  const result = await response.json().catch(() => null);
  if (!response.ok || !result)
    throw Error(result?.error || 'Could not reach UniBuddy. Try again.');
  return result;
}
