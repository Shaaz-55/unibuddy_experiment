import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import { useAuth } from './AuthContext';
import { api } from '../lib/api';
import { getConnection, getUnreadCount } from '../lib/network';
const NetworkContext = createContext(null);
const empty = { profiles: [], messages: [], connections: [] };
export function NetworkProvider({ children }) {
  const { user } = useAuth();
  const id = user?.id;
  const [snapshot, setSnapshot] = useState(empty);
  const [storageError, setStorageError] = useState(false);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++seq.current;
    try {
      const data = await api('network');
      if (version === seq.current) {
        setSnapshot({ ...data, owner: id });
        setStorageError(false);
      }
    } catch {
      if (version === seq.current) setStorageError(true);
    }
  }, [id]);
  useEffect(() => {
    if (!id) {
      setSnapshot(empty);
      return;
    }
    refresh();
    const stream = new EventSource('/api/events');
    stream.onmessage = refresh;
    const timer = setInterval(refresh, 60000);
    return () => {
      stream.close();
      clearInterval(timer);
    };
  }, [id, refresh]);
  const network = id && snapshot.owner === id ? snapshot : empty;
  const act = useCallback(
    async (action) => {
      try {
        await api('action', action);
        await refresh();
        return { success: true };
      } catch (e) {
        return { success: false, error: e.message };
      }
    },
    [refresh],
  );
  const markRead = useCallback(
    (connectionId) =>
      act({
        type: 'read',
        connectionId,
      }),
    [act],
  );
  const connections = network.connections.filter((connection) =>
    [connection.from, connection.to].includes(user?.id),
  );
  const incomingRequests = connections.filter(
    (connection) =>
      connection.status === 'pending' && connection.to === user?.id,
  );
  const acceptedConnections = connections.filter(
    (connection) => connection.status === 'accepted',
  );
  return (
    <NetworkContext.Provider
      value={{
        ...network,
        connections,
        allConnections: network.connections,
        incomingRequests,
        acceptedConnections,
        storageError,
        markRead,
        unreadCount: getUnreadCount(network, user?.id),
        connectionWith: (peerId) => getConnection(network, user?.id, peerId),
        unreadFor: (connectionId) =>
          getUnreadCount(network, user?.id, connectionId),
        requestConnection: (peerId) =>
          act({
            type: 'request',
            peerId,
          }),
        acceptConnection: (connectionId) =>
          act({
            type: 'accept',
            connectionId,
          }),
        removeConnection: (connectionId) =>
          act({
            type: 'remove',
            connectionId,
          }),
        sendMessage: (connectionId, message, client) =>
          act({
            type: 'send',
            client,
            connectionId,
            text: message,
          }),
      }}
    >
      {children}
    </NetworkContext.Provider>
  );
}
export function useNetwork() {
  const context = useContext(NetworkContext);
  if (!context)
    throw new Error('useNetwork must be used within a NetworkProvider');
  return context;
}
