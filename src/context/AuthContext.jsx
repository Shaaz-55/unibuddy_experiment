import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
} from 'react';
import { api, identify } from '../lib/api';
import { useToast } from './ToastContext';
const AuthContext = createContext(null);
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const { showToast } = useToast();
  const [authModal, setAuthModal] = useState({ isOpen: false, mode: 'login' });
  const change = useCallback((u) => {
    identify(u);
    setUser(u);
  }, []);
  useEffect(() => {
    let live = true;
    api('me')
      .then((u) => {
        if (live) change(u);
      })
      .catch(() => {})
      .finally(() => {
        if (live) setLoading(false);
      });
    const ended = () => change(null);
    window.addEventListener('session-ended', ended);
    return () => {
      live = false;
      window.removeEventListener('session-ended', ended);
    };
  }, [change]);
  const openLoginModal = useCallback(
    () =>
      setAuthModal({
        isOpen: true,
        mode: 'login',
      }),
    [],
  );
  const openRegisterModal = useCallback(
    () =>
      setAuthModal({
        isOpen: true,
        mode: 'register',
      }),
    [],
  );
  const openSeniorModal = useCallback(
    () =>
      setAuthModal({
        isOpen: true,
        mode: 'senior',
      }),
    [],
  );
  const closeAuthModal = useCallback(
    () =>
      setAuthModal((prev) => ({
        ...prev,
        isOpen: false,
      })),
    [],
  );

  async function verify(input) {
    const u = await api('verify', input);
    change(u);
    closeAuthModal();
    return u;
  }
  async function updateProfile(data) {
    try {
      change(await api('profile', data));
      return true;
    } catch (e) {
      showToast(e.message);
      return false;
    }
  }
  async function logout() {
    try {
      await api('logout', {});
      change(null);
      return true;
    } catch (e) {
      showToast('Logout failed. Please try again.');
      return false;
    }
  }
  if (loading) return <p role="status">Checking your campus pass…</p>;
  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        authModal,
        openLoginModal,
        openRegisterModal,
        openSeniorModal,
        closeAuthModal,
        verify,
        updateProfile,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
