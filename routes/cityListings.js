const express = require("express");
const router = express.Router();
const database = require("../services/database");
const tables = require("../constants/tableNames");
const categories = require("../constants/categories");
const subcategories = require("../constants/subcategories");
const defaultImageCount = require("../constants/defaultImagesInBucketCount");
const roles = require("../constants/roles");
const supportedLanguages = require("../constants/supportedLanguages");
const status = require("../constants/status");
const AppError = require("../utils/appError");
const authentication = require("../middlewares/authentication");
const deepl = require("deepl-node");
const imageUpload = require("../utils/imageUpload");
const compressImage = require("../utils/compressImage");
const pdfUpload = require("../utils/pdfUpload");
const objectDelete = require("../utils/imageDelete");
const getDateInFormate = require("../utils/getDateInFormate");
const imageDeleteMultiple = require("../utils/imageDeleteMultiple");
const imageDeleteAsync = require("../utils/imageDeleteAsync");
const getPdfImage = require("../utils/getPdfImage");
const { createListing } = require('../services/listingFunctions');
const rateLimit = require('express-rate-limit');
// const createRateLimitMiddleware = require("./rateLimitMiddleware");
const sendPushNotification = require("../services/sendPushNotification");
const optionalAuthentication = require("../v1/middlewares/optionalAuthentication");

// const radiusSearch = require('../services/handler')

const DEFAULTIMAGE = "Defaultimage";

const rateLogger = rateLimit({
    windowMs: 5 * 1000, // 5 seconds
    max: 1, // Max 1 request per 5 seconds
    handler: (req, res, next, options) => {
        console.log(`Repeated request detected from ${req.ip}.`);
        req.repeatedRequest = true;
        next(); // Proceed to the next middleware
    },
    standardHeaders: false, // Disable the RateLimit-* headers
    legacyHeaders: false, // Disable the X-RateLimit-* headers
    skipSuccessfulRequests: false, // Skip counting successful requests
});

router.get("/", optionalAuthentication, async function (req, res, next) {
    const params = req.query;
    const cityId = req.cityId;
    const filters = {};
    const translator = new deepl.Translator(process.env.DEEPL_AUTH_KEY);

    let listings = [];

    if (!cityId) {
        return next(new AppError(`CityId not given`, 400));
    }
    if (isNaN(Number(cityId)) || Number(cityId) <= 0) {
        return next(new AppError(`Invalid City '${cityId}' given`, 404));
    } else {
        try {
            const response = await database.get(tables.CITIES_TABLE, {
                id: cityId,
            });
            if (response.rows && response.rows.length === 0) {
                return next(new AppError(`Invalid City '${cityId}' given`, 404));
            }
        } catch (err) {
            return next(new AppError(err));
        }
    }

    const pageNo = params.pageNo || 1;
    const pageSize = params.pageSize || 9;
    if (isNaN(Number(pageNo)) || Number(pageNo) <= 0) {
        return next(
            new AppError(`Please enter a positive integer for pageNo`, 400)
        );
    }

    if (
        isNaN(Number(pageSize)) ||
        Number(pageSize) <= 0 ||
        Number(pageSize) > 20
    ) {
        return next(
            new AppError(
                `Please enter a positive integer less than or equal to 20 for pageSize`,
                400
            )
        );
    }

    if (req.roleId === roles.Admin && params.statusId) {
        try {
            const response = await database.get(
                tables.STATUS_TABLE,
                { id: params.statusId },
                null,
                cityId
            );

            const data = response.rows;
            if (data && data.length === 0) {
                return next(
                    new AppError(`Invalid Status '${params.statusId}' given`, 400)
                );
            }
        } catch (err) {
            return next(new AppError(err));
        }
        filters.statusId = params.statusId;
    } else {
        filters.statusId = status.Active;
    }

    if (params.categoryId) {
        try {
            const response = await database.get(
                tables.CATEGORIES_TABLE,
                { id: params.categoryId, isEnabled: true }
            );
            const data = response.rows;
            if (data && data.length === 0) {
                return next(
                    new AppError(`Invalid Category '${params.categoryId}' given`, 400)
                );
            }
        } catch (err) {
            return next(new AppError(err));
        }
        filters.categoryId = params.categoryId;
    }

    if (params.subcategoryId) {
        if (!params.categoryId)
            return next(new AppError(`categoryId not present`, 400));
        try {
            const response = await database.get(
                tables.SUBCATEGORIES_TABLE,
                { id: params.subcategoryId, categoryId: params.categoryId },
                null,
                cityId
            );
            const data = response.rows;
            if (data && data.length === 0) {
                return next(
                    new AppError(
                        `Invalid subcategory '${params.subcategoryId}' given`,
                        400
                    )
                );
            }
        } catch (err) {
            return next(new AppError(err));
        }
        filters.subcategoryId = params.subcategoryId;
    }

    if (params.userId) {
        try {
            const response = await database.get(
                tables.USER_CITYUSER_MAPPING_TABLE,
                { userId: params.userId, cityId },
                null
            );

            const data = response.rows;
            if (data) {
                filters.userId = data[0].cityUserId;
            }
        } catch (err) {
            return next(new AppError(err));
        }
    }

    try {
        const response = await database.get(
            tables.LISTINGS_TABLE,
            filters,
            null,
            cityId,
            pageNo,
            pageSize
        );
        listings = response.rows;
    } catch (err) {
        return next(new AppError(err));
    }

    const noOfListings = listings.length;
    if (
        noOfListings > 0 &&
        params.translate &&
        supportedLanguages.includes(params.translate)
    ) {
        try {
            const textToTranslate = [];

            listings.forEach((listing) => {
                textToTranslate.push(listing.title);
                textToTranslate.push(listing.description);
            });
            const translations = await translator.translateText(
                textToTranslate,
                null,
                params.translate
            );

            for (let i = 0; i < noOfListings; i++) {
                if (
                    translations[2 * i].detectedSourceLang !==
                    params.translate.slice(0, 2)
                ) {
                    listings[i].titleLanguage = translations[2 * i].detectedSourceLang;
                    listings[i].titleTranslation = translations[2 * i].text;
                }
                if (
                    translations[2 * i + 1].detectedSourceLang !==
                    params.translate.slice(0, 2)
                ) {
                    listings[i].descriptionLanguage =
                        translations[2 * i + 1].detectedSourceLang;
                    listings[i].descriptionTranslation = translations[2 * i + 1].text;
                }
            }
        } catch (err) {
            return next(new AppError(err));
        }
    }

    listings.forEach(listing => delete listing.viewCount);
    res.status(200).json({
        status: "success",
        data: listings,
    });
});

router.get("/:id", rateLogger, async function (req, res, next) {
    const id = req.params.id;
    const cityId = req.cityId;

    if (!cityId || isNaN(cityId)) {
        return next(new AppError(`invalid cityId given`, 400));
    }
    if (isNaN(Number(id)) || Number(id) <= 0) {
        next(new AppError(`Invalid ListingsId ${id}`, 404));
        return;
    }

    if (isNaN(Number(id)) || Number(cityId) <= 0) {
        return next(new AppError(`City is not present`, 404));
    } else {
        try {
            const response = await database.get(tables.CITIES_TABLE, {
                id: cityId,
            });
            if (response.rows && response.rows.length === 0) {
                return next(new AppError(`Invalid City '${cityId}' given`, 404));
            }
        } catch (err) {
            return next(new AppError(err));
        }
    }

    database
        .get(tables.LISTINGS_TABLE, { id }, null, cityId)
        .then(async (response) => {
            const data = response.rows;
            if (!data || data.length === 0) {
                return next(new AppError(`Listings with id ${id} does not exist`, 404));
            }
            const listingImagesList = await database.get(
                tables.LISTINGS_IMAGES_TABLE,
                { listingId: id },
                null,
                cityId
            );

            const logo =
                listingImagesList.rows && listingImagesList.rows.length > 0
                    ? listingImagesList.rows[0].logo
                    : null;

            if (process.env.IS_LISTING_VIEW_COUNT && !req.repeatedRequest) {
                try {
                    await database.update(
                        tables.LISTINGS_TABLE,
                        { viewCount: data[0].viewCount + 1 },
                        { id },
                        cityId
                    );
                } catch (err) {
                    return next(new AppError(`Failed to update view count: ${err.message}`, 500));
                }
            }

            // get polls if the categoryId name is polls
            if (data[0].categoryId === categories.Polls) {
                const pollOptions = await database.get(tables.POLL_OPTIONS_TABLE, { listingId: id }, null, cityId)
                data[0].pollOptions = pollOptions.rows;
            }

            delete data[0].viewCount;
            res.status(200).json({
                status: "success",
                data: { ...data[0], logo, otherlogos: listingImagesList.rows },
            });
        })
        .catch((err) => {
            return next(new AppError(err));
        });
});

router.post("/", authentication, async function (req, res, next) {
    const payload = req.body;
    let cityId = req.cityId;
    if (isNaN(Number(cityId)) || Number(cityId) <= 0) {
        return next(new AppError(`Invalid City '${cityId}' given`, 400));
    }
    cityId = Number(cityId)
    try {
        const response = await createListing([cityId], payload, req.userId, req.roleId)
        const listingId = response.find(r => r.cityId === cityId).listingId
        return res.status(200).json({
            status: "success",
            id: listingId,
        });
    } catch (err) {
        if (err instanceof AppError) {
            return next(err);
        }
        return next(new AppError(err));
    }
});

router.patch("/:id", authentication, async function (req, res, next) {
    const id = +req.params.id;
    const cityId = req.cityId;
    const payload = req.body;
    const updationData = {};

    if (!cityId || isNaN(cityId)) {
        return next(new AppError(`invalid cityId given`, 400));
    }

    if (isNaN(Number(id)) || Number(id) <= 0) {
        next(new AppError(`Invalid ListingsId ${id}`, 404));
        return;
    }

    let response = await database.get(
        tables.USER_CITYUSER_MAPPING_TABLE,
        { userId: req.userId, cityId },
        "cityUserId"
    );

    // The current user might not be in the city db
    const cityUserId =
        response.rows && response.rows.length > 0
            ? response.rows[0].cityUserId
            : null;

    response = await database.get(tables.LISTINGS_TABLE, { id }, null, cityId);

    if (!response.rows || response.rows.length === 0) {
        return next(new AppError(`Listing with id ${id} does not exist`, 404));
    }
    const currentListingData = response.rows[0];
    let subcategory = false;
    const currCategoryId = currentListingData.categoryId;

    updationData.updatedAt = new Date()
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");

    if (payload.categoryId) {
        try {
            const response = await database.get(
                tables.CATEGORIES_TABLE,
                { id: payload.categoryId, isEnabled: true }
            );

            const data = response.rows;
            if (data && data.length === 0) {
                return next(
                    new AppError(`Invalid Category '${payload.categoryId}' given`, 400)
                );
            }
            if (data[0].noOfSubcategories > 0) {
                subcategory = true;
            } else {
                updationData.subcategoryId = null;
                delete payload.subcategoryId;
            }

            if (currCategoryId === categories.Polls && payload.categoryId !== categories.Polls) {
                // delete poll options with listingId; id if category is changed from polls
                await database.deleteData(tables.POLL_OPTIONS_TABLE, { listingId: id }, cityId);
            }
            if (currCategoryId !== categories.Polls && payload.categoryId === categories.Polls) {
                // create poll options with listingId; id if category is changed to polls
                if (!payload.pollOptions || !Array.isArray(payload.pollOptions) || payload.pollOptions.length === 0) {
                    next(new AppError(`Invalid Poll Options`, 400));
                } else if (payload.pollOptions.length > 10) {
                    next(new AppError(`Poll options length cannot exceed 10`))
                } else {
                    // assert polloption.title is not empty, is a string and is less than 255 characters
                    for (const option of payload.pollOptions) {
                        if (!option.title || typeof option.title !== 'string' || option.title.length > 255) {
                            next(new AppError(`Invalid Poll Option`, 400));
                        }
                    }
                    // verify that no two poll options have the same title
                    const pollOptions = payload.pollOptions.map((option) => option.title);
                    if (new Set(pollOptions).size !== pollOptions.length) {
                        next(new AppError(`Poll Options cannot have the same title`, 400));
                    }
                    for (const option of payload.pollOptions) {
                        await database.create(tables.POLL_OPTIONS_TABLE, {
                            id,
                            title: option.title,
                        }, cityId);
                    }
                }
            }
        } catch (err) {
            return next(new AppError(err));
        }
        updationData.categoryId = payload.categoryId;

        if (payload.categoryId === categories.Polls) {
            if (!payload.pollOptions || !Array.isArray(payload.pollOptions) || payload.pollOptions.length === 0) {
                next(new AppError(`Invalid Poll Options`, 400));
            }
            // assert polloption.title is not empty, is a string and is less than 255 characters
            for (const option of payload.pollOptions) {
                if (!option.title || typeof option.title !== 'string' || option.title.length > 255) {
                    next(new AppError(`Invalid Poll Option`, 400));
                }
            }
            // verify that no two poll options have the same title.  if so, next(erro)r
            // else create new poll options
            const pollOptionTitles = payload.pollOptions.map((option) => option.title);
            if (new Set(pollOptionTitles).size !== pollOptionTitles.length) next(new AppError(`Poll Options cannot have the same title`, 400));

            const payloadPollOptionIds = payload.pollOptions
                .filter(option => option.id)
                .map(option => option.id);
            // get the existing poll options
            const existingPollOptions = await database.get(tables.POLL_OPTIONS_TABLE, { listingId: id }, null, cityId)
            const existingPollOptionTitles = existingPollOptions.rows.map((option) => option.title);
            const existingPollOptionsIdMap = {}
            for (const option of existingPollOptions.rows) {
                existingPollOptionsIdMap[option.id] = option
            }
            // if the existingPollOption.id is not in the payload.pollOptionIds, delete it
            for (const option of existingPollOptions.rows) {
                if (!payloadPollOptionIds.includes(option.id)) {
                    // if the existingPollOptions are not present in the payload, delete them
                    await database.deleteData(tables.POLL_OPTIONS_TABLE, { id: option.id }, cityId);
                }
            }

            // if the payload options are not present in the existingPollOptions,
            for (const option of payload.pollOptions) {
                if (option.id && existingPollOptionsIdMap[option.id] && existingPollOptionsIdMap[option.id].title !== option.title) {
                    // update the existing poll options if pollOptionId is given and title is changed
                    const pollOption = existingPollOptionsIdMap[option.id];
                    if (pollOption.title !== option.title) {
                        pollOption.title = option.title;
                        await database.update(tables.POLL_OPTIONS_TABLE, pollOption, { id: option.id }, cityId);
                    }
                } else if (!existingPollOptionTitles.includes(option.title) && !option.id) {
                    await database.create(tables.POLL_OPTIONS_TABLE, {
                        title: option.title,
                        listingId: id
                    }, cityId);
                }
            }

        }

        try {
            if (
                parseInt(payload.categoryId) === categories.News &&
                !payload.timeless
            ) {
                if (payload.expiryDate) {
                    updationData.expiryDate = getDateInFormate(
                        new Date(payload.expiryDate)
                    );
                } else {
                    updationData.expiryDate = getDateInFormate(
                        new Date(
                            new Date(updationData.updatedAt).getTime() +
                            1000 * 60 * 60 * 24 * 14
                        )
                    );
                }
            } else if (parseInt(payload.categoryId) === categories.Events) {
                if (payload.startDate) {
                    updationData.startDate = getDateInFormate(
                        new Date(payload.startDate)
                    );
                } else {
                    return next(new AppError(`Start date is not present`, 400));
                }

                if (payload.endDate) {
                    updationData.endDate = getDateInFormate(new Date(payload.endDate));
                    updationData.expiryDate = getDateInFormate(
                        new Date(new Date(payload.endDate).getTime() + 1000 * 60 * 60 * 24)
                    );
                } else {
                    updationData.expiryDate = getDateInFormate(
                        new Date(
                            new Date(payload.startDate).getTime() + 1000 * 60 * 60 * 24
                        )
                    );
                }
            } else {
                updationData.expiryDate = null;
            }
        } catch (error) {
            return next(new AppError(`Invalid time format ${error}`, 400));
        }

        try {
            const response = await database.get(
                tables.LISTINGS_IMAGES_TABLE,
                { listingId: id },
                null,
                cityId
            );

            const hasDefaultImage =
                response &&
                response.rows &&
                response.rows.length === 1 &&
                response.rows[0].logo.startsWith("admin");

            if (hasDefaultImage) {
                await database.deleteData(
                    tables.LISTINGS_IMAGES_TABLE,
                    { id: response.rows[0].id },
                    cityId
                );
                await addDefaultImage(cityId, id, payload.categoryId);
            }
        } catch (err) {
            return next(new AppError(err));
        }
    }
    if (payload.subcategoryId && subcategory) {
        if (!subcategory) {
            return next(
                new AppError(
                    `Invalid Sub Category. Category Id = '${payload.categoryId}' doesn't have a subcategory.`,
                    400
                )
            );
        }
        try {
            const response = await database.get(
                tables.SUBCATEGORIES_TABLE,
                { id: payload.subcategoryId },
                null,
                cityId
            );

            const data = response.rows;
            if (data && data.length === 0) {
                return next(
                    new AppError(
                        `Invalid Sub Category '${payload.subcategoryId}' given`,
                        400
                    )
                );
            }
        } catch (err) {
            return next(new AppError(err));
        }
        updationData.subcategoryId = payload.subcategoryId;
    }
    if (currentListingData.userId !== cityUserId && req.roleId !== roles.Admin) {
        return next(
            new AppError(`You are not allowed to access this resource`, 403)
        );
    }
    if (payload.title) {
        if (payload.title.length > 255) {
            return next(
                new AppError(`Length of Title cannot exceed 255 characters`, 400)
            );
        }
        updationData.title = payload.title;
    }
    if (payload.place) {
        updationData.place = payload.place;
    }
    if (payload.description) {
        if (payload.description.length > 65535) {
            return next(
                new AppError(
                    `Length of Description cannot exceed 65535 characters`,
                    400
                )
            );
        }
        updationData.description = payload.description;
    }

    if (payload.media) {
        updationData.media = payload.media;
    }
    if (payload.address) {
        updationData.address = payload.address;
    }

    if (payload.email && payload.email !== currentListingData.email) {
        const re =
            /^(([^<>()\[\]\\.,;:\s@"]+(\.[^<>()\[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;
        if (!re.test(payload.email)) {
            return next(new AppError(`Invalid email given`, 400));
        }
        updationData.email = payload.email;
    }

    if (payload.phone && payload.phone !== currentListingData.phone) {
        const re = /^[+][(]{0,1}[0-9]{1,3}[)]{0,1}[-\s./0-9]$/g;
        if (!re.test(payload.phone)) {
            return next(new AppError(`Invalid Phone number given`, 400));
        }
        updationData.phone = payload.phone;
    }

    if (payload.website) {
        updationData.website = payload.website;
    }
    if (payload.price) {
        updationData.price = payload.price;
    }
    if (payload.discountPrice) {
        updationData.discountPrice = payload.discountPrice;
    }
    if (payload.zipcode) {
        updationData.zipcode = payload.zipcode;
    }
    if (payload.logo && payload.removeImage) {
        return next(
            new AppError(
                `Invalid Input, logo and removeImage both fields present`,
                400
            )
        );
    }

    if (payload.pdf && payload.removePdf) {
        return next(
            new AppError(`Invalid Input, pdf and removePdf both fields present`, 400)
        );
    }
    if (payload.pdf) {
        updationData.pdf = payload.pdf;
    }
    if (payload.removePdf) {
        updationData.pdf = null;
    }

    if (
        payload.statusId &&
        payload.statusId !== currentListingData.statusId &&
        req.roleId === roles.Admin
    ) {
        try {
            const response = await database.get(
                tables.STATUS_TABLE,
                { id: payload.statusId },
                null,
                cityId
            );

            const data = response.rows;
            if (data && data.length === 0) {
                return next(
                    new AppError(`Invalid Status '${payload.statusId}' given`, 400)
                );
            }
            updationData.statusId = payload.statusId;
        } catch (err) {
            return next(new AppError(err));
        }
    }
    if (payload.longitude) {
        updationData.longitude = payload.longitude;
    }
    if (payload.latitude) {
        updationData.latitude = payload.latitude;
    }

    try {
        if (payload.startDate) {
            updationData.startDate = getDateInFormate(new Date(payload.startDate));
        }
        
        if (payload.endDate) {
            if (parseInt(payload.subcategoryId) === subcategories.timelessNews){
                return next(new AppError(`Timeless News should not have an end date.`, 400));
            }
            updationData.endDate = getDateInFormate(new Date(payload.endDate));
            updationData.expiryDate = getDateInFormate(new Date(new Date(payload.endDate).getTime() + 1000 * 60 * 60 * 24));
        }
    } catch (error) {
        return next(new AppError(`Invalid time format ${error}`, 400));
    }

    try {
        const hasDefaultImage = payload.logo !== null || payload.otherlogos.length !== 0 ||  payload.hasAttachment ? false : true;
        if(hasDefaultImage){
            const categoryName = Object.keys(categories).find(key => categories[key] === +payload.categoryId);
            const query = `select count(LI.id) as LICount from heidi_city_${cityId}.listing_images LI where LI.logo like '%${categoryName}%'`;
            const categoryImage = await database.callQuery(query);
            const categoryCount = categoryImage.rows.length > 0 && categoryImage.rows[0].LICount;
            const moduloValue = (categoryCount % defaultImageCount[categoryName]) + 1;
            const imageName = `admin/${categoryName}/${DEFAULTIMAGE}${moduloValue}.png`;
            addDefaultImage(cityId,id,imageName);
        }

        await database.update(tables.LISTINGS_TABLE, updationData, { id }, cityId)
        if (parseInt(payload.categoryId) === categories.News && parseInt(payload.subcategoryId) === subcategories.newsflash && payload.status === status.Active && req.roleId === roles.Admin) {
            await sendPushNotification.sendPushNotificationToAll("warnings", "Eilmeldung", updationData.title || currentListingData.title , { cityId, id })
        }
        return res.status(200).json({
            status: "success",
            id,
        });
    } catch (error) {
        return next(new AppError(error));
    }
});

router.delete("/:id", authentication, async function (req, res, next) {
    try {
        const id = req.params.id;
        const cityId = req.cityId;

        if (!cityId || isNaN(cityId)) {
            return next(new AppError(`invalid cityId given`, 400));
        }
        if (isNaN(Number(id)) || Number(id) <= 0) {
            next(new AppError(`Invalid entry ${id}`, 404));
            return;
        }

        try {
            const response = await database.get(tables.CITIES_TABLE, {
                id: cityId,
            });
            if (response.rows && response.rows.length === 0) {
                return next(new AppError(`Invalid City '${cityId}' given`, 404));
            }
        } catch (err) {
            return next(new AppError(err));
        }

        let response = await database.get(
            tables.LISTINGS_TABLE,
            { id },
            null,
            cityId
        );
        if (!response.rows || response.rows.length === 0) {
            return next(new AppError(`Listing with id ${id} does not exist`, 404));
        }

        const currentListingData = response.rows[0];

         const query = `
            SELECT logo
            FROM listing_images
            WHERE logo LIKE ?
        `;

        const prefix = `user_${req.userId}/city_${cityId}_listing_${id}%`;

        const {rows: listingImages} = await database.callQuery(query, [prefix], cityId);
        const userImageList = listingImages.map(img => ({
            Key: img.logo
        }));
        response = await database.get(
            tables.USER_CITYUSER_MAPPING_TABLE,
            { userId: req.userId, cityId },
            "cityUserId"
        );

        if (
            req.roleId !== roles.Admin &&
            (!response.rows ||
                response.rows.length === 0 ||
                response.rows[0].cityUserId !== currentListingData.userId)
        ) {
            return next(
                new AppError(`You are not allowed to access this resource`, 403)
            );
        }

        const onSucccess = async () => {
            await database.deleteData(
                tables.LISTINGS_IMAGES_TABLE,
                { listingId: id },
                cityId
            );
            // delete poll options with listingId: id
            if (currentListingData.categoryId === categories.Polls) {
                await database.deleteData(tables.POLL_OPTIONS_TABLE, { listingId: id }, cityId);
            }
            await database.deleteData(tables.LISTINGS_TABLE, { id }, cityId);
            return res.status(200).json({
                status: "success",
            });
        };
        const onFail = (err) => {
            return next(new AppError("Image Delete failed with Error Code: " + err));
        };
        await imageDeleteMultiple(
            userImageList,
            onSucccess,
            onFail
        );
    } catch (err) {
        return next(new AppError(err));
    }
});

router.post(
    "/:id/imageUpload",
    authentication,
    async function (req, res, next) {
        const listingId = req.params.id;
        const cityId = req.cityId;

        if (!cityId) {
            return next(new AppError(`City is not present`, 404));
        } else {
            try {
                const response = await database.get(tables.CITIES_TABLE, {
                    id: cityId,
                });
                if (response.rows && response.rows.length === 0) {
                    return next(new AppError(`City '${cityId}' not found`, 404));
                }
            } catch (err) {
                return next(new AppError(err));
            }
        }

        if (isNaN(Number(listingId)) || Number(listingId) <= 0) {
            next(new AppError(`Invalid ListingsId ${listingId} given`, 400));
            return;
        }

        let response = await database.get(
            tables.USER_CITYUSER_MAPPING_TABLE,
            { userId: req.userId, cityId },
            "cityUserId"
        );

        // The current user might not be in the city db
        const cityUserId =
            response.rows && response.rows.length > 0
                ? response.rows[0].cityUserId
                : null;

        response = await database.get(
            tables.LISTINGS_TABLE,
            { id: listingId },
            null,
            cityId
        );
        if (!response.rows || response.rows.length === 0) {
            return next(
                new AppError(`Listing with id ${listingId} does not exist`, 404)
            );
        }
        const currentListingData = response.rows[0];

        if (
            currentListingData.userId !== cityUserId &&
            req.roleId !== roles.Admin
        ) {
            return next(
                new AppError(`You are not allowed to access this resource`, 403)
            );
        }
        if (currentListingData.pdf && currentListingData.pdf.length > 0) {
            return next(
                new AppError(`Pdf is present in listing So can not upload image.`, 403)
            );
        }

        const image = req.files?.image;
        const imageArr = image ? (image.length > 1 ? image : [image]) : [];

        const hasIncorrectMime = imageArr.some(
            (i) => !i.mimetype.includes("image/")
        );
        if (hasIncorrectMime) {
            return next(new AppError(`Invalid Image type`, 403));
        }

        let imageOrder = 0;
        response = await database.get(
            tables.LISTINGS_IMAGES_TABLE,
            { listingId },
            null,
            cityId
        );

        if (response.rows && response.rows.length > 0) {
            if (response.rows[0].logo.startsWith("admin/")) {
                await database.deleteData(
                    tables.LISTINGS_IMAGES_TABLE,
                    { listingId },
                    cityId
                );
            } else {
                const existingImages = response.rows;
                const imagesToRetain = existingImages.filter((value) =>
                    (req.body.image || []).includes(value.logo)
                );
                const imagesToDelete = existingImages.filter(
                    (value) => !imagesToRetain.map((i2r) => i2r.logo).includes(value.logo)
                );

                if (imagesToDelete && imagesToDelete.length > 0) {
                    await imageDeleteAsync.deleteMultiple(
                        imagesToDelete.map((i) => i.logo)
                    );
                    await database.deleteData(
                        tables.LISTINGS_IMAGES_TABLE,
                        { id: imagesToDelete.map((i) => i.id) },
                        cityId
                    );
                }

                if (imagesToRetain && imagesToRetain.length > 0) {
                    for (const imageToRetain of imagesToRetain) {
                        await database.update(
                            tables.LISTINGS_IMAGES_TABLE,
                            { imageOrder: ++imageOrder },
                            { id: imageToRetain.id },
                            cityId
                        );
                    }
                }
                if (imagesToRetain.length === 0 && imageArr.length === 0) {
                    await addDefaultImage(
                        cityId,
                        listingId,
                        currentListingData.categoryId
                    );
                }
            }
        }

        try {
            for (const individualImage of imageArr) {
                imageOrder++;
                let compressed;
                try {
                    compressed = await compressImage(
                        individualImage.data,
                        individualImage.mimetype,
                        { maxWidth: 1920, maxHeight: 1920, quality: 75 }
                    );
                } catch {
                    return next(new AppError("Invalid or unsupported image file", 400));
                }
                const filePath = `user_${req.userId}/city_${cityId}_listing_${listingId}_${imageOrder}_${Date.now()}`;
                const { uploadStatus, objectKey } = await imageUpload(
                    { data: compressed.data },
                    filePath,
                    compressed.mimetype
                );
                if (uploadStatus === "Success") {
                    await database.create(
                        tables.LISTINGS_IMAGES_TABLE,
                        {
                            listingId,
                            imageOrder,
                            logo: objectKey,
                        },
                        cityId
                    );
                } else {
                    return next(new AppError("Image Upload failed"));
                }
            }
            return res.status(200).json({
                status: "success",
            });
        } catch (err) {
            return next(new AppError(err));
        }
    }
);

router.post(
    "/:id/vote",
    async function (req, res, next) {
        const listingId = req.params.id;
        const cityId = req.cityId;
        if (!cityId || isNaN(Number(cityId)) || Number(cityId) <= 0) {
            return next(new AppError(`City is not present`, 404));
        } else {
            try {
                const response = await database.get(tables.CITIES_TABLE, {
                    id: cityId,
                });
                if (response.rows && response.rows.length === 0) {
                    return next(new AppError(`City '${cityId}' not found`, 404));
                }
            } catch (err) {
                return next(new AppError(err));
            }
        }

        if (isNaN(Number(listingId)) || Number(listingId) <= 0) {
            next(new AppError(`Invalid ListingsId ${listingId} given`, 400));
            return;
        }

        const optionIdStr = req.body.optionId;
        if (!optionIdStr) {
            return next(new AppError(`OptionId not provided`, 400));
        }
        const optionId = Number(optionIdStr);
        if (isNaN(optionId) || optionId <= 0) {
            return next(new AppError(`Invalid OptionId ${optionId} given`, 400));
        }

        const requestVote = Number(req.body.vote);
        if (isNaN(requestVote) || (requestVote !== 1 && requestVote !== -1))
            return next(new AppError(`Invalid Vote ${requestVote} given`, 400));

        const response = await database.get(
            tables.LISTINGS_TABLE,
            { id: listingId },
            null,
            cityId
        );
        if (!response.rows || response.rows.length === 0) {
            return next(
                new AppError(`Listing with id ${listingId} does not exist`, 404)
            );
        }
        const currentListingData = response.rows[0];
        if (currentListingData.categoryId !== categories.Polls) {
            return next(new AppError(`This listing is not a poll`, 400));
        }
        // get poll options for the listing
        const pollOptions = await database.get(tables.POLL_OPTIONS_TABLE, { listingId }, null, cityId)
        if (pollOptions.rows.length === 0) {
            return next(new AppError(`No poll options found for this listing`, 404));
        }

        try {
            const pollOption = pollOptions.rows.find((option) => option.id === optionId)
            if (!pollOption) {
                return next(new AppError(`OptionId not found`, 404));
            }

            const voteCount = pollOption.votes + requestVote;
            if (voteCount < 0) {
                return next(new AppError(`Vote count cannot be negative`, 400));
            }
            await database.update(tables.POLL_OPTIONS_TABLE, { votes: voteCount }, { id: optionId }, cityId)
            return res.status(200).json({
                status: "success",
                votes: voteCount
            });

        } catch (err) {
            return next(new AppError(err));
        }
    }
);

router.post("/:id/pdfUpload", authentication, async function (req, res, next) {
    const listingId = req.params.id;
    const cityId = req.cityId;

    if (!cityId) {
        return next(new AppError(`City is not present`, 404));
    } else {
        try {
            const response = await database.get(tables.CITIES_TABLE, {
                id: cityId,
            });
            if (response.rows && response.rows.length === 0) {
                return next(new AppError(`City '${cityId}' not found`, 404));
            }
        } catch (err) {
            return next(new AppError(err));
        }
    }

    if (isNaN(Number(listingId)) || Number(listingId) <= 0) {
        next(new AppError(`Invalid ListingsId ${listingId} given`, 400));
        return;
    }

    let response = await database.get(
        tables.USER_CITYUSER_MAPPING_TABLE,
        { userId: req.userId, cityId },
        "cityUserId"
    );

    // The current user might not be in the city db
    const cityUserId =
        response.rows && response.rows.length > 0
            ? response.rows[0].cityUserId
            : null;

    response = await database.get(
        tables.LISTINGS_TABLE,
        { id: listingId },
        null,
        cityId
    );
    if (!response.rows || response.rows.length === 0) {
        return next(
            new AppError(`Listing with id ${listingId} does not exist`, 404)
        );
    }
    const currentListingData = response.rows[0];

    if (currentListingData.userId !== cityUserId && req.roleId !== roles.Admin) {
        return next(
            new AppError(`You are not allowed to access this resource`, 403)
        );
    }

    if(currentListingData.logo && currentListingData.logo.length > 0) {
        return next(
            new AppError(`Image is present in listing So can not upload pdf.`, 403)
        );
    }
    const { pdf } = req.files ? req.files : false;

    if (!pdf) {
        next(new AppError(`Pdf not uploaded`, 400));
        return;
    }

    const arrayOfAllowedFiles = ["pdf"];
    const arrayOfAllowedFileTypes = ["application/pdf"];

    const fileExtension = pdf.name.slice(
        ((pdf.name.lastIndexOf(".") - 1) >>> 0) + 2
    );

    if (
        !arrayOfAllowedFiles.includes(fileExtension) ||
        !arrayOfAllowedFileTypes.includes(pdf.mimetype)
    ) {
        return next(new AppError(`Invalid Pdf type`, 403));
    }

    response = await database.get(
        tables.LISTINGS_IMAGES_TABLE,
        { listingId },
        null,
        cityId
    );

    if (response.rows && response.rows.length > 0) {
        const imagesToDelete = response.rows;

        if (imagesToDelete && imagesToDelete.length > 0) {
            await imageDeleteAsync.deleteMultiple(
                imagesToDelete.map((i) => i.logo).filter((i) => !i.startsWith("admin/"))
            );
            await database.deleteData(
                tables.LISTINGS_IMAGES_TABLE,
                { id: imagesToDelete.map((i) => i.id) },
                cityId
            );
        }
    }

    try {
        const filePath = `user_${req.userId}/city_${cityId}_listing_${listingId}_${Date.now()}_PDF.pdf`;
        const { uploadStatus, objectKey } = await pdfUpload(pdf, filePath);
        const pdfUploadStatus = uploadStatus;
        const pdfObjectKey = objectKey;

        const updationData = { pdf: pdfObjectKey };
        const pdfBucketPath =
            "https://" + process.env.BUCKET_NAME + "." + process.env.BUCKET_HOST;

        if (pdfUploadStatus === "Success") {
            // create image
            const pdfFilePath = `${pdfBucketPath}/${filePath}`;
            const imageOrder = 1;
            const imagePath = `user_${req.userId}/city_${cityId}_listing_${listingId}_${imageOrder}`;
            const pdfImageBuffer = await getPdfImage(pdfFilePath);
            const { uploadStatus, objectKey } = await imageUpload(
                pdfImageBuffer,
                imagePath
            );

            if (uploadStatus === "Success") {
                // update logo
                await database.create(
                    tables.LISTINGS_IMAGES_TABLE,
                    {
                        listingId,
                        imageOrder,
                        logo: objectKey,
                    },
                    cityId
                );
            }

            await database.update(
                tables.LISTINGS_TABLE,
                updationData,
                { id: listingId },
                cityId
            );

            return res.status(200).json({
                status: "success",
            });
        } else {
            return next(new AppError("pdf Upload failed"));
        }
    } catch (err) {
        return next(new AppError(err));
    }
});

router.delete(
    "/:id/imageDelete",
    authentication,
    async function (req, res, next) {
        const id = req.params.id;
        const cityId = req.cityId;

        if (!cityId) {
            return next(new AppError(`City is not present`, 404));
        } else {
            try {
                const response = await database.get(tables.CITIES_TABLE, {
                    id: cityId,
                });
                if (response.rows && response.rows.length === 0) {
                    return next(new AppError(`City '${cityId}' not found`, 404));
                }
            } catch (err) {
                return next(new AppError(err));
            }
        }

        if (isNaN(Number(id)) || Number(id) <= 0) {
            next(new AppError(`Invalid ListingsId ${id}`, 404));
            return;
        }

        let response = await database.get(
            tables.USER_CITYUSER_MAPPING_TABLE,
            { userId: req.userId, cityId },
            "cityUserId"
        );

        // The current user might not be in the city db
        const cityUserId =
            response.rows && response.rows.length > 0
                ? response.rows[0].cityUserId
                : null;

        response = await database.get(tables.LISTINGS_TABLE, { id }, null, cityId);
        if (!response.rows || response.rows.length === 0) {
            return next(new AppError(`Listing with id ${id} does not exist`, 404));
        }
        const currentListingData = response.rows[0];

        if (
            currentListingData.userId !== cityUserId &&
            req.roleId !== roles.Admin
        ) {
            return next(
                new AppError(`You are not allowed to access this resource`, 403)
            );
        }

       
        const query = `
            SELECT logo
            FROM listing_images
            WHERE logo LIKE ?
        `;

        const prefix = `user_${req.userId}/city_${cityId}_listing_${id}%`;

        const {rows: listingImages} = await database.callQuery(query, [prefix], cityId);
        const userImageList = listingImages.map(img => ({
            Key: img.logo
        }));

        try {
            const onSucccess = async () => {
                await database.deleteData(
                    tables.LISTINGS_IMAGES_TABLE,
                    { listingId: id },
                    cityId
                );
                await addDefaultImage(cityId, id, currentListingData.categoryId);
                return res.status(200).json({
                    status: "success",
                });
            };
            const onFail = (err) => {
                return next(
                    new AppError("Image Delete failed with Error Code: " + err)
                );
            };
            await imageDeleteMultiple(
                userImageList,
                onSucccess,
                onFail
            );
        } catch (err) {
            return next(new AppError(err));
        }
    }
);

router.delete(
    "/:id/pdfDelete",
    authentication,
    async function (req, res, next) {
        const id = req.params.id;
        const cityId = req.cityId;

        if (!cityId) {
            return next(new AppError(`City is not present`, 404));
        } else {
            try {
                const response = await database.get(tables.CITIES_TABLE, {
                    id: cityId,
                });
                if (response.rows && response.rows.length === 0) {
                    return next(new AppError(`City '${cityId}' not found`, 404));
                }
            } catch (err) {
                return next(new AppError(err));
            }
        }

        if (isNaN(Number(id)) || Number(id) <= 0) {
            next(new AppError(`Invalid ListingsId ${id}`, 404));
            return;
        }

        let response = await database.get(
            tables.USER_CITYUSER_MAPPING_TABLE,
            { userId: req.userId, cityId },
            "cityUserId"
        );

        // The current user might not be in the city db
        const cityUserId =
            response.rows && response.rows.length > 0
                ? response.rows[0].cityUserId
                : null;

        response = await database.get(tables.LISTINGS_TABLE, { id }, null, cityId);
        if (!response.rows || response.rows.length === 0) {
            return next(new AppError(`Listing with id ${id} does not exist`, 404));
        }
        const currentListingData = response.rows[0];

        if (
            currentListingData.userId !== cityUserId &&
            req.roleId !== roles.Admin
        ) {
            return next(
                new AppError(`You are not allowed to access this resource`, 403)
            );
        }
        try {
            const onSucccess = async () => {
                const updationData = {};
                updationData.pdf = "";

                await database.update(
                    tables.LISTINGS_TABLE,
                    updationData,
                    { id },
                    cityId
                );
                return res.status(200).json({
                    status: "success",
                });
            };
            const onFail = (err) => {
                return next(new AppError("Pdf Delete failed with Error Code: " + err));
            };
            await objectDelete(
                `user_${req.userId}/city_${cityId}_listing_${id}_PDF.pdf`,
                onSucccess,
                onFail
            );
        } catch (err) {
            return next(new AppError(err));
        }
    }
);

async function addDefaultImage(cityId, listingId, categoryId) {
    const imageOrder = 1;
    const categoryName = Object.keys(categories).find(
        (key) => categories[key] === +categoryId
    );
    const query = `select count(LI.id) as LICount from heidi_city_${cityId}.listing_images LI where LI.logo like '%${categoryName}%'`;
    const categoryImage = await database.callQuery(query);
    const categoryCount = categoryImage.rows.length > 0 && categoryImage.rows[0].LICount || 0;
    const moduloValue = ((categoryCount % defaultImageCount[categoryName]) || 0) + 1;
    const imageName = `admin/${categoryName}/${DEFAULTIMAGE}${moduloValue}.png`;
    return await database.create(
        tables.LISTINGS_IMAGES_TABLE,
        {
            listingId,
            imageOrder,
            logo: imageName,
        },
        cityId
    );
}

module.exports = router;
