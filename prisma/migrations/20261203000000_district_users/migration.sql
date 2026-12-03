CREATE TABLE "DistrictUser" (
    "districtId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "DistrictUser_pkey" PRIMARY KEY ("districtId", "userId")
);

CREATE INDEX "DistrictUser_userId_idx" ON "DistrictUser"("userId");

ALTER TABLE "DistrictUser" ADD CONSTRAINT "DistrictUser_districtId_fkey"
    FOREIGN KEY ("districtId") REFERENCES "District"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DistrictUser" ADD CONSTRAINT "DistrictUser_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
