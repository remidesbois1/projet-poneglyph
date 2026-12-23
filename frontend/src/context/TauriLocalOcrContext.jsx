"use client";

import React, { createContext, useContext } from 'react';
import { useTauriLocalOcr } from '@/hooks/useTauriLocalOcr';
import { INITIAL_MODEL_STATUS, LOCAL_OCR_MODELS, localModelActions, localModelFields } from '@/hooks/useTauriLocalOcrModels';

const UNAVAILABLE_MESSAGE = 'L’OCR local est indisponible sur cette page.';
const refuse = async () => ({ ok: false, error: UNAVAILABLE_MESSAGE });
const refuseRun = async () => {
    throw new Error(UNAVAILABLE_MESSAGE);
};

/** Value outside of the provider: same shape as the hook, with no desktop app behind it. */
const EMPTY_LOCAL_OCR = Object.freeze({
    isTauri: false,
    isCheckingLocalConnection: false,
    desktopInfo: null,
    canUnloadLocalModels: false,
    localHealth: null,
    localConnectionState: { status: 'unavailable', failureCount: 0, lastOkAt: null, lastError: null },
    localError: null,
    refreshLocalDiagnostics: async () => ({ health: null }),
    unloadLocalOcrModels: refuse,
    ...Object.assign({}, ...LOCAL_OCR_MODELS.map(model => ({
        ...localModelFields(model, INITIAL_MODEL_STATUS),
        ...localModelActions(model, { download: refuse, load: refuse, unload: refuse, run: refuseRun }),
    }))),
});

const TauriLocalOcrContext = createContext(EMPTY_LOCAL_OCR);

export function TauriLocalOcrProvider({ children }) {
    const localOcr = useTauriLocalOcr();
    return (
        <TauriLocalOcrContext.Provider value={localOcr}>
            {children}
        </TauriLocalOcrContext.Provider>
    );
}

export function useTauriLocalOcrContext() {
    return useContext(TauriLocalOcrContext);
}
