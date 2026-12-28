import { AppWindow, Chrome, ShieldCheck } from "lucide-react"
import { FormattedMessage } from "react-intl"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { BrowserUseSettings } from "./BrowserUseSettings"
import { ChromeUseSettings } from "./ChromeUseSettings"
import { BrowserPermissionsSettings } from "./BrowserPermissionsSettings"

export function BrowserSettings({ initialSurface = "built-in" }: { initialSurface?: "built-in" | "chrome" }) {
    return (
        <Tabs defaultValue={initialSurface} className="gap-6">
            <TabsList>
                <TabsTrigger value="built-in">
                    <AppWindow />
                    <FormattedMessage id="settings.browser.surface.builtIn" defaultMessage="Built-in Browser" />
                </TabsTrigger>
                <TabsTrigger value="chrome">
                    <Chrome />
                    <FormattedMessage id="settings.browser.surface.chrome" defaultMessage="Chrome" />
                </TabsTrigger>
                <TabsTrigger value="permissions">
                    <ShieldCheck />
                    <FormattedMessage id="settings.browser.surface.permissions" defaultMessage="Permissions" />
                </TabsTrigger>
            </TabsList>
            <TabsContent value="built-in"><BrowserUseSettings /></TabsContent>
            <TabsContent value="chrome"><ChromeUseSettings /></TabsContent>
            <TabsContent value="permissions"><BrowserPermissionsSettings /></TabsContent>
        </Tabs>
    )
}
