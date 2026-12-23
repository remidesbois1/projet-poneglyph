"use client";
import React, { useCallback, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useUserProfile } from '@/hooks/useUserProfile';
import { useManga } from '@/context/MangaContext';


import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetTitle,
    SheetTrigger,
} from "@/components/ui/sheet";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import LegalLinks from '@/components/LegalLinks';
import LocalOcrStatusIndicator from '@/components/LocalOcrStatusIndicator';
import { cn } from '@/lib/utils';


import { LogOut, User, Shield, ShieldAlert, Book, Sparkles, Menu, Search, Image as ImageIcon, Inbox, Settings2, Library } from "lucide-react";

const ROLE_LABELS = { Admin: 'Administrateur', Modo: 'Modérateur', User: 'Contributeur' };
const MENU_ITEM = 'flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left font-medium text-slate-100 transition-colors hover:bg-white/8';

function MenuTitle({ children }) {
    return <p className="mb-1 mt-4 px-2 text-[11px] font-bold uppercase tracking-widest text-slate-400 first:mt-0">{children}</p>;
}

function MenuIcon({ Icon, className }) {
    return (
        <span className={cn('rounded border border-white/10 bg-white/8 p-1.5 text-slate-300', className)}>
            <Icon aria-hidden="true" size={18} />
        </span>
    );
}

/** SheetClose would ignore these clicks: next/link prevents their default action. The menu closes itself instead. */
function MenuLink({ href, Icon, iconClassName, onNavigate, children }) {
    return (
        <Link href={href} prefetch={false} onClick={onNavigate} className={MENU_ITEM}>
            <MenuIcon Icon={Icon} className={iconClassName} />
            {children}
        </Link>
    );
}

const Header = ({ onOpenApiKeyModal }) => {
    const { user, signOut, isGuest } = useAuth();
    const isMember = Boolean(user) && !isGuest;
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const closeMenu = () => setIsMenuOpen(false);
    const { profile } = useUserProfile();
    const router = useRouter();
    const pathname = usePathname();
    const { mangaSlug } = useManga();
    const searchParams = useSearchParams();

    const queryString = searchParams.toString();
    const loginUrl = pathname
        ? `/login?next=${encodeURIComponent(pathname + (queryString ? `?${queryString}` : ''))}`
        : '/login';

    const handleLogout = async () => {
        await signOut();
        router.push('/login');
    };

    const isAdmin = profile?.role === 'Admin';
    const isModo = profile?.role === 'Modo';

    const getLinkStyle = useCallback((path) => {
        const fullPath = `/${mangaSlug}${path}`;
        const isActive = pathname === fullPath;
        return `relative flex h-16 items-center text-sm font-semibold transition-colors duration-200 ${isActive ? "text-[#8dbbff] after:absolute after:bottom-0 after:left-0 after:h-0.5 after:w-full after:rounded-full after:bg-[#3d86ff]" : "text-slate-300 hover:text-white"}`;
    }, [mangaSlug, pathname]);

    const getInitials = useCallback((email) => {
        if (!email) return "U";
        return email.substring(0, 2).toUpperCase();
    }, []);

    const getHref = useCallback((path) => `/${mangaSlug}${path}`, [mangaSlug]);

    return (
        <header className="sticky top-0 z-50 w-full border-b border-white/10 bg-[#040b14]/82 backdrop-blur-xl">
            <div className="mx-auto flex h-20 items-center justify-between px-4 sm:px-8">

                <div className="flex items-center gap-2.5">
                    <Link
                        href={pathname === `/${mangaSlug}/dashboard` ? `/` : `/${mangaSlug}/dashboard`}
                        prefetch={false}
                        className="group flex items-center gap-3"
                    >
                        <img src="/favicon-96x96.png" alt="" className="h-11 w-11 transition-transform duration-200 group-hover:scale-105" />
                        <span className="text-lg font-black tracking-tight text-white">
                            Projet Poneglyph
                        </span>
                    </Link>
                    <LocalOcrStatusIndicator />
                </div>

                
                <nav className="hidden items-center gap-8 md:flex">
                    <Link href={getHref('/dashboard')} prefetch={false} className={getLinkStyle('/dashboard')}>
                        Bibliothèque
                    </Link>
                    <Link href={getHref('/search')} prefetch={false} className={getLinkStyle('/search')}>
                        Recherche
                    </Link>
                    {isMember && (
                        <Link href={getHref('/my-submissions')} prefetch={false} className={getLinkStyle('/my-submissions')}>
                            Mes soumissions
                        </Link>
                    )}
                    {isMember && (isAdmin || isModo) && (
                        <Link href={getHref('/moderation')} prefetch={false} className={getLinkStyle('/moderation')}>
                            Modération
                        </Link>
                    )}
                    {isMember && isAdmin && (
                        <>
                            <Link href={getHref('/admin')} prefetch={false} className={getLinkStyle('/admin')}>
                                Admin
                            </Link>
                            <Link href={getHref('/admin/data')} prefetch={false} className={getLinkStyle('/admin/data')}>
                                Explorateur
                            </Link>
                        </>
                    )}
                </nav>

                
                
                <div className="flex items-center gap-2 sm:gap-4">
                    
                    <div className="hidden md:block">
                        {isMember ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button variant="ghost" aria-label="Mon compte" className="relative h-11 w-11 rounded-full border border-white/14 bg-white/8 p-0 text-white shadow-sm hover:bg-white/14">
                                        <Avatar className="h-10 w-10">
                                            <AvatarFallback className="bg-transparent text-sm font-black text-white">{getInitials(user.email)}</AvatarFallback>
                                        </Avatar>
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="w-56" align="end" forceMount>
                                    <DropdownMenuLabel className="font-normal">
                                        <div className="flex flex-col space-y-1">
                                            <p className="text-sm font-medium leading-none">Connecté</p>
                                            <p className="text-xs leading-none text-muted-foreground">
                                                {user.email}
                                            </p>
                                        </div>
                                    </DropdownMenuLabel>
                                    <DropdownMenuSeparator />
                                    {(isAdmin || isModo) && (
                                        <DropdownMenuItem onClick={() => router.push(getHref('/moderation'))}>
                                            <Shield className="mr-2 h-4 w-4" />
                                            <span>Modération</span>
                                        </DropdownMenuItem>
                                    )}
                                    {isAdmin && (
                                        <DropdownMenuItem onClick={() => router.push(getHref('/admin'))}>
                                            <ShieldAlert className="mr-2 h-4 w-4" />
                                            <span>Administration</span>
                                        </DropdownMenuItem>
                                    )}
                                    <DropdownMenuItem asChild>
                                        <Link href="/mon-compte" prefetch={false}>
                                            <User className="mr-2 h-4 w-4" />
                                            <span>Mon compte</span>
                                        </Link>
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={onOpenApiKeyModal} className="cursor-pointer">
                                        <Sparkles className="mr-2 h-4 w-4 text-amber-500" />
                                        <span>Clés API IA</span>
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem asChild><Link href="/mentions-legales" prefetch={false}>Mentions légales</Link></DropdownMenuItem>
                                    <DropdownMenuItem asChild><Link href="/confidentialite" prefetch={false}>Confidentialité</Link></DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem onClick={handleLogout} className="text-red-300 focus:text-red-200">
                                        <LogOut className="mr-2 h-4 w-4 text-red-300" />
                                        <span>Déconnexion</span>
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : (
                            <div className="flex items-center gap-2">
                                {isGuest && (
                                    <Badge variant="outline" className="border-white/14 bg-white/6 text-slate-300">
                                        Mode invité
                                    </Badge>
                                )}
                                <Button asChild size="sm"><Link href={loginUrl} prefetch={false}>Connexion</Link></Button>
                            </div>
                        )}
                    </div>

                    
                    <div className="md:hidden">
                        <Sheet open={isMenuOpen} onOpenChange={setIsMenuOpen}>
                            <SheetTrigger asChild>
                                <Button variant="ghost" size="icon" aria-label="Ouvrir le menu" className="h-11 w-11 text-slate-200 hover:bg-white/10 hover:text-white">
                                    <Menu aria-hidden="true" className="h-6 w-6" />
                                </Button>
                            </SheetTrigger>
                            <SheetContent side="right" className="flex w-[280px] flex-col border-white/10 bg-[#06111e] p-0 text-slate-100">
                                <SheetHeader className="border-b border-white/10 p-6 text-left">
                                    <SheetTitle className="text-xl font-bold text-white">Menu</SheetTitle>
                                    <SheetDescription className="sr-only">Navigation, réglages et compte</SheetDescription>
                                    <div className="mt-4 flex items-center gap-3">
                                        <Avatar className="h-10 w-10 border border-white/14">
                                            <AvatarFallback className="bg-white/8 text-sm font-bold text-white">{isMember ? getInitials(user.email) : <User aria-hidden="true" size={18} />}</AvatarFallback>
                                        </Avatar>
                                        <div className="flex min-w-0 flex-col">
                                            <span className="max-w-[170px] truncate text-sm font-semibold">{isMember ? user.email : 'Visiteur'}</span>
                                            <span className="text-xs text-slate-400">{isMember ? ROLE_LABELS[profile?.role] || 'Membre' : 'Sans compte'}</span>
                                        </div>
                                    </div>
                                </SheetHeader>

                                <nav aria-label="Menu principal" className="flex flex-1 flex-col gap-1 overflow-y-auto px-4 py-4">
                                    <MenuTitle>Navigation</MenuTitle>
                                    <MenuLink onNavigate={closeMenu} href={getHref('/dashboard')} Icon={Book}>Bibliothèque</MenuLink>
                                    <MenuLink onNavigate={closeMenu} href={getHref('/search')} Icon={Search}>Recherche</MenuLink>

                                    {isMember && (
                                        <>
                                            <MenuTitle>Espace de travail</MenuTitle>
                                            <MenuLink onNavigate={closeMenu} href={getHref('/my-submissions')} Icon={Inbox} iconClassName="text-amber-300">Mes soumissions</MenuLink>
                                            {(isAdmin || isModo) && <MenuLink onNavigate={closeMenu} href={getHref('/moderation')} Icon={Shield} iconClassName="text-amber-300">Modération</MenuLink>}
                                        </>
                                    )}
                                    {isMember && isAdmin && (
                                        <>
                                            <MenuTitle>Administration</MenuTitle>
                                            <MenuLink onNavigate={closeMenu} href={getHref('/admin')} Icon={Library} iconClassName="text-red-300">Gérer la bibliothèque</MenuLink>
                                            <MenuLink onNavigate={closeMenu} href={getHref('/admin?tab=covers')} Icon={ImageIcon} iconClassName="text-red-300">Couvertures</MenuLink>
                                            <MenuLink onNavigate={closeMenu} href={getHref('/admin?tab=security')} Icon={ShieldAlert} iconClassName="text-red-300">Sécurité</MenuLink>
                                            <MenuLink onNavigate={closeMenu} href={getHref('/admin/data')} Icon={Settings2} iconClassName="text-red-300">Explorateur</MenuLink>
                                        </>
                                    )}

                                    <MenuTitle>Paramètres</MenuTitle>
                                    {isMember && <MenuLink onNavigate={closeMenu} href="/mon-compte" Icon={User}>Mon compte</MenuLink>}
                                    <button type="button" onClick={() => { closeMenu(); onOpenApiKeyModal(); }} className={MENU_ITEM}>
                                        <MenuIcon Icon={Sparkles} className="text-emerald-300" />
                                        Clés API IA
                                    </button>
                                </nav>

                                <div className="space-y-4 border-t border-white/10 p-6">
                                    {isMember ? (
                                        <Button variant="outline" className="h-11 w-full gap-2 border-red-300/30 bg-red-400/10 text-red-200 hover:bg-red-400/20 hover:text-red-100" onClick={handleLogout}>
                                            <LogOut aria-hidden="true" size={18} />
                                            Déconnexion
                                        </Button>
                                    ) : (
                                        <Link href={loginUrl} prefetch={false} className="poneglyph-blue-button flex h-11 w-full items-center justify-center gap-2 rounded-md text-sm font-medium">
                                            <User aria-hidden="true" size={18} />
                                            Se connecter
                                        </Link>
                                    )}
                                    <LegalLinks className="justify-center text-xs text-slate-300" />
                                </div>
                            </SheetContent>
                        </Sheet>
                    </div>
                </div>
            </div>
        </header>
    );
};

export default Header;
