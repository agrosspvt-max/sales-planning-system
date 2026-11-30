-- Keep every uploaded Sales Register row per calendar month (planned and unplanned dealers) for Territory Plan.
-- New tables only: no existing data is read, changed or removed.
CREATE TABLE "SalesUploadMonth" (
    "id" TEXT NOT NULL,
    "monthKey" TEXT NOT NULL,
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "coveredDealerIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesUploadMonth_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SalesUploadActual" (
    "monthId" TEXT NOT NULL,
    "dealerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "amount" DECIMAL(14,4) NOT NULL,

    CONSTRAINT "SalesUploadActual_pkey" PRIMARY KEY ("monthId","dealerId","productId")
);

CREATE UNIQUE INDEX "SalesUploadMonth_monthKey_key" ON "SalesUploadMonth"("monthKey");
CREATE INDEX "SalesUploadActual_dealerId_idx" ON "SalesUploadActual"("dealerId");

ALTER TABLE "SalesUploadActual" ADD CONSTRAINT "SalesUploadActual_monthId_fkey" FOREIGN KEY ("monthId") REFERENCES "SalesUploadMonth"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SalesUploadActual" ADD CONSTRAINT "SalesUploadActual_dealerId_fkey" FOREIGN KEY ("dealerId") REFERENCES "Dealer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SalesUploadActual" ADD CONSTRAINT "SalesUploadActual_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
