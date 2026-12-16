'use client';
import type { Me } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { api, setCsrfToken } from './api';

export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const me = await api<Me>('/me');
      setCsrfToken(me.csrfToken);
      return me;
    },
  });
}
