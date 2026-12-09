"use client";

import SwaggerUI from "swagger-ui-react";
import "swagger-ui-react/swagger-ui.css";

export default function SwaggerClient() {
    return (
        <div className="min-h-screen bg-white">
            <div className="bg-gradient-to-r from-blue-600 to-indigo-600 text-white p-4 shadow-lg">
                <div className="container mx-auto">
                    <h1 className="text-2xl font-bold">Documentação da API WA-AKG</h1>
                    <p className="text-blue-100 text-sm mt-1">
                        Documentação interativa da API
                    </p>
                </div>
            </div>
            <div className="container mx-auto">
                <SwaggerUI url="/api/docs" />
            </div>
        </div>
    );
}
