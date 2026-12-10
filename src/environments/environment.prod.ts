export const environment = {
    // Keep production on the approved API-only path; Broadcast requires separate authorization.
    taskSyncMode: 'api-only' as const,
    recurrenceReadEnabled: false as const,
    production: true,
    supabaseUrl: 'https://xvrcqlecgxmttrixvpln.supabase.co',
    supabaseAnonKey: 'sb_publishable_KDk0BLNvEtURDJNzxjbOkg_4fy3gEkv',
};
