// Whether this window has admin mode on (components/Admin.tsx). The key goes along with every request, so the engine lets
// this window past the admin's locks.
import { create } from 'zustand';
import { setAdminKey } from '../api';
import type { Found } from './texts';

type Admin = { key: string; editing: boolean; found: Found[] | null };
export const useAdmin = create<Admin>(() => ({ key: '', editing: false, found: null }));
useAdmin.subscribe((s) => setAdminKey(s.key));
