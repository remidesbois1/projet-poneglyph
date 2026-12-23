import Link from 'next/link';
import LegalPage, { LegalSection } from '@/components/LegalPage';
import { GITHUB_ISSUES_URL } from '@/lib/site';

export const metadata = {
    title: 'Confidentialité',
    description: 'Les données que le Projet Poneglyph traite, à qui elles sont transmises et comment exercer vos droits.',
    alternates: { canonical: '/confidentialite' },
};

export default function PrivacyPage() {
    return (
        <LegalPage title="Confidentialité" updatedAt="23 décembre 2026">
            <LegalSection title="En bref">
                <ul>
                    <li>Vous pouvez chercher et consulter les pages sans compte.</li>
                    <li>Le site n’affiche pas de publicité et n’utilise pas d’outil de mesure d’audience.</li>
                    <li>Une recherche « Sémantique » est envoyée à Voyage AI et à Google. Une recherche « Textuel » reste sur nos services.</li>
                    <li>Une image déposée dans la recherche « Visuelle » reste dans votre navigateur. Seul le texte lu dans ses bulles nous est envoyé.</li>
                </ul>
                <p>Le responsable du traitement est Rémi Desbois, éditeur du site (voir les <Link href="/mentions-legales">mentions légales</Link>).</p>
            </LegalSection>

            <LegalSection title="Votre recherche">
                <p>Le texte cherché est transmis à notre API, qui interroge la base de données. En mode « Sémantique », il est aussi envoyé à Voyage AI et à Google (API Gemini), qui le convertissent en valeurs comparables à celles des pages. Voyage AI reçoit ensuite ce texte et la description des pages trouvées pour les classer. Votre adresse IP ne leur est pas transmise : la demande part de notre serveur.</p>
                <p>N’écrivez pas d’information personnelle dans le champ de recherche. La recherche figure dans l’adresse de la page, afin que vous puissiez partager un lien : elle reste donc dans l’historique de votre navigateur.</p>
                <p>Le site n’enregistre plus les recherches depuis août 2026. Des journaux plus anciens, qui peuvent associer l’adresse e-mail d’un membre à ses recherches, existent encore en base. Ils ne servent plus et peuvent être supprimés sur demande.</p>
            </LegalSection>

            <LegalSection title="Votre adresse IP">
                <ul>
                    <li><strong>Limitation des abus.</strong> L’API compte les demandes par adresse IP. Ce compteur est gardé en mémoire, le temps d’une fenêtre d’une heure au plus, puis il disparaît.</li>
                    <li><strong>Bannissement.</strong> En cas d’abus, un administrateur peut bannir une adresse IP. L’adresse, le motif et la date sont conservés jusqu’à la levée du bannissement.</li>
                    <li><strong>Journaux techniques.</strong> Les journaux de l’API notent la route appelée, le résultat et la durée. Ils ne contiennent ni l’adresse IP, ni le texte des recherches.</li>
                </ul>
                <p>Cloudflare, qui achemine le trafic, et Contabo, qui héberge le serveur, voient aussi passer votre adresse IP.</p>
            </LegalSection>

            <LegalSection title="Votre compte">
                <p>Les comptes sont accordés sur demande. Nous conservons votre adresse e-mail, votre nom d’utilisateur, votre rôle, un mot de passe chiffré par Supabase, ainsi que vos contributions : bulles, corrections, décisions de modération et leur date.</p>
                <p>Ces données servent à vous identifier et à suivre les modifications. Elles sont gardées tant que le compte existe.</p>
                <p>Depuis la page <Link href="/mon-compte">Mon compte</Link>, vous pouvez télécharger vos données et supprimer votre compte. Votre mot de passe est demandé pour la suppression. Vos contributions restent alors dans l’index, de façon anonyme, sous le nom « Compte supprimé ».</p>
            </LegalSection>

            <LegalSection title="Modèles et services d’IA">
                <p>Certains outils tournent dans votre navigateur. Leurs modèles sont téléchargés depuis Hugging Face, qui reçoit alors votre adresse IP. Le téléchargement commence seulement quand vous utilisez la fonction.</p>
                <p>Les membres et les utilisateurs du bac à sable peuvent aussi enregistrer leur propre clé d’API. Elle reste dans leur navigateur et sert uniquement aux analyses qu’ils lancent :</p>
                <ul>
                    <li><strong>Google Gemini</strong> : l’image et la clé partent directement du navigateur vers Google. Pour certaines tâches d’administration, la clé passe par notre API.</li>
                    <li><strong>DeepSeek et Mistral</strong> : l’image et la clé passent par notre serveur, qui les relaie sans les conserver.</li>
                    <li><strong>OpenAI</strong> : depuis l’application de bureau seulement, avec le compte ChatGPT de l’utilisateur.</li>
                </ul>
                <p>Ces services appliquent leurs propres règles de conservation.</p>
            </LegalSection>

            <LegalSection title="Ce qui est gardé dans votre navigateur">
                <p>Ces éléments sont nécessaires au fonctionnement du site. Aucun ne sert à vous suivre.</p>
                <ul>
                    <li><strong>Session</strong> : le jeton de connexion Supabase, le mode invité, et le fait qu’un compte a déjà été utilisé sur cet appareil.</li>
                    <li><strong>Clés d’API</strong> : effacées à la déconnexion, ou à la fermeture de l’onglet si vous choisissez « pour cette session seulement ».</li>
                    <li><strong>Préférences</strong> : modèles choisis, position des fenêtres, guide déjà vu, import en cours.</li>
                    <li><strong>Dernière recherche</strong> : effacée à la fermeture de l’onglet.</li>
                    <li><strong>Modèles d’IA</strong> : gardés en cache pour éviter un nouveau téléchargement.</li>
                    <li><strong>Un cookie, <code>ai_models</code></strong> : il retient cinq minutes les réglages des modèles d’IA. Il ne contient aucune donnée personnelle.</li>
                </ul>
                <p>Vous pouvez tout effacer depuis les réglages de votre navigateur. Cloudflare peut ajouter un cookie de sécurité pour distinguer les robots.</p>
            </LegalSection>

            <LegalSection title="Destinataires">
                <ul>
                    <li><strong>Contabo GmbH</strong> (Allemagne) : hébergement du site et de l’API.</li>
                    <li><strong>Supabase</strong> : comptes et base de données.</li>
                    <li><strong>Cloudflare</strong> : acheminement du trafic et stockage des images.</li>
                    <li><strong>Voyage AI et Google</strong> : recherche sémantique.</li>
                    <li><strong>Hugging Face</strong> : téléchargement des modèles.</li>
                    <li><strong>Google, DeepSeek, Mistral et OpenAI</strong> : analyses lancées par l’utilisateur avec sa propre clé ou son propre compte.</li>
                </ul>
                <p>Plusieurs de ces sociétés sont établies hors de l’Union européenne : aux États-Unis pour la plupart, en Chine pour DeepSeek. Vos données peuvent donc y être traitées. Vos données ne sont pas vendues.</p>
            </LegalSection>

            <LegalSection title="Vos droits">
                <p>Le traitement des recherches et des adresses IP repose sur l’intérêt légitime : fournir le service et le protéger des abus. Celui des comptes est nécessaire pour vous donner l’accès que vous avez demandé.</p>
                <p>Vous pouvez demander à consulter vos données, à les corriger, à les supprimer, à en recevoir une copie ou vous opposer à leur traitement. Un membre peut exporter ses données et supprimer son compte lui-même depuis la page <Link href="/mon-compte">Mon compte</Link>. Pour toute autre demande, écrivez sur <a href={GITHUB_ISSUES_URL} target="_blank" rel="noopener noreferrer">GitHub</a>. Ces demandes sont publiques : n’y écrivez aucune donnée personnelle, un échange privé vous sera proposé.</p>
                <p>Vous pouvez aussi adresser une réclamation à la <a href="https://www.cnil.fr/fr/plaintes" target="_blank" rel="noopener noreferrer">CNIL</a>.</p>
            </LegalSection>
        </LegalPage>
    );
}
