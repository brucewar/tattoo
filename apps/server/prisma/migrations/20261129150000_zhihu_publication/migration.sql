ALTER TYPE "Platform" ADD VALUE 'zhihu';
CREATE UNIQUE INDEX "Account_platform_appId_key" ON "Account"("platform", "appId");
DROP INDEX "Account_appId_key";
