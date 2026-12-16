import React from 'react';
import { Navigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';

export default function AdminRoute({ children }) {
    const { isAuthenticated, role, authLoading } = useApp();

    if (authLoading) {
        return (
            <div
                style={{
                    height: 'calc(100vh - 62px)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '10px',
                    background: 'var(--bg-canvas)',
                    color: 'var(--text-secondary)',
                    fontSize: '0.875rem',
                }}
            >
                <div
                    className="mono"
                    style={{
                        fontSize: '11px',
                        letterSpacing: '0.16em',
                        color: 'var(--accent-primary)',
                        fontWeight: 700,
                    }}
                >
                    VORTEX-GEN · VERIFYING ACCESS
                </div>
                <div>Checking session permissions...</div>
            </div>
        );
    }

    const isAdmin = isAuthenticated && (role === 'admin' || role === 'superadmin');

    if (!isAdmin) {
        return <Navigate to="/login" replace />;
    }

    return children;
}
