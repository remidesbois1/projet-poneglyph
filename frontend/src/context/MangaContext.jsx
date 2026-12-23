"use client";
import React, { createContext, useContext, useMemo } from 'react';

const MangaContext = createContext();

/** The series comes from the server layout, which already answered 404 for an unknown slug. */
export function MangaProvider({ manga, children }) {
    const value = useMemo(() => ({ mangaSlug: manga.slug, currentManga: manga }), [manga]);

    return (
        <MangaContext.Provider value={value}>
            {children}
        </MangaContext.Provider>
    );
}

export function useManga() {
    return useContext(MangaContext);
}
