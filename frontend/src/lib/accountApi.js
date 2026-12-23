import apiClient from './apiClient';
import { supabase } from './supabaseClient';

export const DELETION_CONFIRMATION = 'SUPPRIMER';

/** Returns null when the name cannot be read: it is only shown. */
export async function getUsername(userId) {
    const { data } = await supabase.from('profiles').select('username').eq('id', userId).maybeSingle();
    return data?.username ?? null;
}

export const exportAccount = () => apiClient.get('/account/export').then((response) => response.data);

export const deleteAccount = ({ confirmation, password }) => apiClient.delete('/account', {
    data: { confirmation, password },
});
