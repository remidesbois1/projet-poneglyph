"use client";
import React, { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import Header from '@/components/Header';
import LegalLinks from '@/components/LegalLinks';
import { MangaProvider } from "@/context/MangaContext";
import { TauriLocalOcrProvider } from '@/context/TauriLocalOcrContext';
import { Dialog } from "@/components/ui/dialog";
import AiAccessDialog from '@/components/AiAccessDialog';

export default function MangaShell({ manga, children }) {
    const [showApiKeyModal, setShowApiKeyModal] = useState(false);
    // The reader needs the full height of the screen; its legal links stay in the mobile menu and the account menu.
    const isReader = usePathname()?.startsWith(`/${manga.slug}/annotate/`);
    const closeApiKeyModal = () => setShowApiKeyModal(false);

    useEffect(() => {
        const handleOpenModal = () => setShowApiKeyModal(true);
        window.addEventListener('open-api-key-modal', handleOpenModal);
        return () => window.removeEventListener('open-api-key-modal', handleOpenModal);
    }, []);

    return (
        <MangaProvider manga={manga}>
            <TauriLocalOcrProvider>
                <div className="poneglyph-app">
                    <section className="poneglyph-shell mx-auto flex h-screen max-w-[1600px] flex-col overflow-hidden border-x">
                        <Header onOpenApiKeyModal={() => setShowApiKeyModal(true)} />
                        <main className="page-transition min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-7 sm:px-8 lg:px-10">
                            {children}
                        </main>
                        {!isReader && (
                            <footer className="hidden shrink-0 items-center justify-end border-t border-white/8 px-8 py-1.5 text-xs text-slate-400 md:flex lg:px-10">
                                <LegalLinks />
                            </footer>
                        )}
                    </section>
                </div>
            </TauriLocalOcrProvider>

            <Dialog open={showApiKeyModal} onOpenChange={setShowApiKeyModal}>
                <AiAccessDialog onSave={closeApiKeyModal} onSaveDeepSeek={closeApiKeyModal} onSaveMistral={closeApiKeyModal} />
            </Dialog>
        </MangaProvider>
    );
}
