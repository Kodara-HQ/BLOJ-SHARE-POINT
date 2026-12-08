import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { libraryKeys } from '../api/library';
import { activityKey } from '../api/notifications';
import { useRealtime } from './context';

/**
 * While mounted, follow one document live: a new version saved anywhere (upload, online editor,
 * restore) refreshes what the page shows. The server only admits people who can view it.
 */
export function useDocumentLive(uuid: string | null | undefined) {
  const { socket } = useRealtime();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!socket || !uuid) return;
    const join = () => socket.emit('doc:join', uuid);
    const onUpdate = (p: { uuid: string }) => {
      if (p.uuid !== uuid) return;
      void queryClient.invalidateQueries({ queryKey: libraryKeys.all });
      void queryClient.invalidateQueries({ queryKey: activityKey('document', uuid) });
    };
    if (socket.connected) join();
    socket.on('connect', join);
    socket.on('document:updated', onUpdate);
    return () => {
      socket.off('connect', join);
      socket.off('document:updated', onUpdate);
      if (socket.connected) socket.emit('doc:leave', uuid);
    };
  }, [socket, uuid, queryClient]);
}
