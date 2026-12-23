import Image from "next/image";
import Link from "next/link";
import LegalLinks from "@/components/LegalLinks";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Frame shared by the login and the password pages. */
export default function AuthCard({ title, description, children }) {
    return (
        <main className="poneglyph-app flex min-h-screen items-center justify-center px-4 py-10">
            <div className="w-full max-w-md">
                <div className="mb-8 flex flex-col items-center text-center">
                    <Link href="/" className="flex flex-col items-center">
                        <Image src="/favicon-96x96.png" alt="" width={52} height={52} className="mb-4 rounded-lg" />
                        <span className="poneglyph-title text-3xl font-black">Projet Poneglyph</span>
                    </Link>
                </div>
                <Card className="poneglyph-panel rounded-xl">
                    <CardHeader className="space-y-1">
                        <CardTitle className="text-center text-2xl font-bold text-white"><h1>{title}</h1></CardTitle>
                        <CardDescription className="text-center text-slate-300">{description}</CardDescription>
                    </CardHeader>
                    <CardContent>{children}</CardContent>
                </Card>
                <LegalLinks className="mt-6 justify-center text-xs text-slate-400" />
            </div>
        </main>
    );
}
