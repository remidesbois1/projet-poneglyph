import AuthenticatedGate from './AuthenticatedGate';

export const metadata = { robots: { index: false } };

export default function AuthenticatedLayout({ children }) {
    return <AuthenticatedGate>{children}</AuthenticatedGate>;
}
