import { useCallback, useEffect, useState } from 'react';
import { api } from '../services/api.js';

// The signed-in user's saved signature. It is uploaded once, kept on the
// account and reused on every form that needs it. Choosing a new image replaces
// the saved one; removing it clears the saved one.
export function useSavedSignature() {
  const [signature, setSignatureState] = useState(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    api('/profile/signature')
      .then((result) => { if (active && result?.signature) setSignatureState(result.signature); })
      .catch(() => {})
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, []);

  const setSignature = useCallback((value) => {
    setSignatureState(value);
    if (value) {
      api('/profile/signature', { method: 'PUT', body: JSON.stringify({ signature: value }) })
        .then((result) => { if (result?.signature) setSignatureState(result.signature); })
        .catch(() => {});
    } else {
      api('/profile/signature', { method: 'DELETE' }).catch(() => {});
    }
  }, []);

  return [signature, setSignature, loaded];
}
