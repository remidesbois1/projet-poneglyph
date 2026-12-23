"use client";

import { startTransition } from "react";
import { useRouter } from "next/navigation";
import SystemMessage from "@/components/SystemMessage";

export default function RootError({ error, reset }) {
    const router = useRouter();
    // The failed render may come from the server: refetch it, then clear the error state.
    const retry = () => startTransition(() => { router.refresh(); reset(); });

    return (
        <SystemMessage role="alert" title="Le site a rencontré un problème" reference={error?.digest} onRetry={retry}>
            Cette page n’a pas pu être chargée. Vérifiez votre connexion, puis réessayez dans quelques instants.
        </SystemMessage>
    );
}
